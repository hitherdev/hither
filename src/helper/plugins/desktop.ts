import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { desktopPackage } from "../../shared/desktop-backend";
import type { AccessPolicy } from "../../shared/protocol";
import {
  isSnapshotToolName,
  truncateSnapshotResult,
} from "../../shared/snapshot-truncation";
import { BundledMcp } from "./bundled-mcp";
import { cachedBundledTool, ensureBundledTool } from "./command";
import type { BundledToolSpec } from "./command";
import { DesktopGrants } from "./desktop-grants";
import { CursorOverlay } from "./desktop-overlay";

const execute = promisify(execFile);

interface AgentDesktopPlatform {
  binaryName: string;
  helperName?: string;
}

const AGENT_DESKTOP_PLATFORMS: Partial<Record<string, AgentDesktopPlatform>> = {
  "darwin-arm64": {
    binaryName: "agent-desktop-darwin-arm64",
    helperName: "agent-desktop-macos-helper",
  },
  "darwin-x64": {
    binaryName: "agent-desktop-darwin-x64",
    helperName: "agent-desktop-macos-helper",
  },
  "linux-arm64": {
    binaryName: "agent-desktop-linux-arm64",
    helperName: "agent-desktop-linux-clipboard-owner",
  },
  "linux-x64": {
    binaryName: "agent-desktop-linux-x64",
    helperName: "agent-desktop-linux-clipboard-owner",
  },
  "win32-arm64": { binaryName: "agent-desktop-win32-arm64.exe" },
  "win32-x64": { binaryName: "agent-desktop-win32-x64.exe" },
};

function currentPlatform(): { key: string; entry: AgentDesktopPlatform } {
  const key = `${process.platform}-${process.arch}`;
  const entry = AGENT_DESKTOP_PLATFORMS[key];
  if (!entry) {
    throw new Error(`desktop_platform_unsupported: ${key}`);
  }
  return { key, entry };
}

async function verifySha256(filePath: string): Promise<void> {
  const expected = (await readFile(`${filePath}.sha256`, "utf-8")).trim();
  const actual = createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
  if (!expected || actual !== expected.toLowerCase()) {
    throw new Error("desktop_binary_checksum_mismatch");
  }
}

async function prepareAgentDesktop(packageDir: string): Promise<void> {
  const { key, entry } = currentPlatform();
  const binDir = join(packageDir, "bin");
  const binaryPath = join(binDir, entry.binaryName);
  await verifySha256(binaryPath);
  if (process.platform !== "win32") {
    await chmod(binaryPath, 0o755);
  }
  if (!entry.helperName) {
    return;
  }
  const bundledHelper = join(binDir, `${entry.helperName}-${key}`);
  const helperPath = join(binDir, entry.helperName);
  await verifySha256(bundledHelper);
  await copyFile(bundledHelper, helperPath);
  if (process.platform !== "win32") {
    await chmod(helperPath, 0o755);
  }
}

const agentDesktopTool: BundledToolSpec = {
  packageName: desktopPackage.name,
  version: desktopPackage.version,
  errorPrefix: "desktop",
  prepare: prepareAgentDesktop,
  resolveCommand: (packageDir, args) => {
    const { entry } = currentPlatform();
    return { executable: join(packageDir, "bin", entry.binaryName), args };
  },
};

async function runAgentDesktop(args: string[]): Promise<string> {
  const command = await ensureBundledTool(agentDesktopTool, args);
  const { stdout } = await execute(command.executable, command.args, {
    timeout: 45_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

function runAgentDesktopNow(args: string[]): void {
  // Process exit must never trigger a network install.
  const command = cachedBundledTool(agentDesktopTool, args);
  if (!command) {
    return;
  }
  spawnSync(command.executable, command.args, {
    timeout: 10_000,
    stdio: "ignore",
    windowsHide: true,
  });
}

const cursor = new CursorOverlay(runAgentDesktop, runAgentDesktopNow);
// The MCP child dies with the helper, but a macOS or Windows cursor renderer
// stays on screen until its session ends.
process.once("exit", () => cursor.endAllNow());

const desktop = new BundledMcp(async () => {
  const session = await cursor.start();
  const command = await ensureBundledTool(
    agentDesktopTool,
    session ? ["mcp", "--session", session] : ["mcp"]
  );
  return {
    ...command,
    stopped: async () => {
      users.clear();
      if (session) {
        await cursor.end(session);
      }
    },
  };
}, "desktop");

/** Connections that have called desktop; revoking the last one stops the server and its cursor. */
const users = new Set<string>();
const revocations = new Map<string, number>();
let revokedBefore = 0;

async function checkDesktop(name: string): Promise<void> {
  if (name === "desktop_session_end") {
    throw new Error(
      "desktop_session_reserved: The helper owns the desktop session that draws your cursor. Call desktop_cursor_overlay_disable to hide the cursor."
    );
  }
  if (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    throw new Error(
      "desktop_graphical_session_required: Start the helper in your graphical login session with AT-SPI enabled."
    );
  }
  if (process.platform !== "darwin") {
    return;
  }
  await macGrants.check(name);
}

const macGrants = new DesktopGrants(
  async () => {
    const stdout = await runAgentDesktop(["status"]);
    return z
      .object({ data: z.object({ permissions: z.unknown() }) })
      .parse(JSON.parse(stdout)).data.permissions;
  },
  () =>
    cachedBundledTool(agentDesktopTool, ["permissions", "--guide"])?.executable
);

export async function callDesktop(
  args: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<unknown> {
  const name = z.string().parse(args.name);
  await checkDesktop(name);
  if (policy) {
    const cutoff = Math.max(
      revokedBefore,
      revocations.get(policy.authority) ?? 0
    );
    if (cutoff && (policy.checkedAt ?? 0) <= cutoff) {
      throw new Error("connection_policy_changed");
    }
    users.add(policy.authority);
  }
  try {
    const result = await desktop.call(name, args.arguments);
    macGrants.invalidateFor(result);
    return isSnapshotToolName(name)
      ? truncateSnapshotResult(result, { kind: "desktop" })
      : result;
  } catch (error) {
    macGrants.invalidateFor(error);
    throw error;
  }
}

/** Forgets a revoked connection, or all of them, and stops desktop control once none remain. */
export async function releaseDesktop(
  authority?: string,
  before = Date.now()
): Promise<void> {
  if (authority === undefined) {
    revokedBefore = Math.max(revokedBefore, before);
    users.clear();
  } else {
    revocations.set(
      authority,
      Math.max(before, revocations.get(authority) ?? 0)
    );
    while (revocations.size > 1024) {
      const oldest = revocations.keys().next().value!;
      revokedBefore = Math.max(revokedBefore, revocations.get(oldest)!);
      revocations.delete(oldest);
    }
    if (!users.delete(authority)) {
      return;
    }
  }
  if (users.size === 0) {
    await desktop.stop();
  }
}

export function desktopUsers(): string[] {
  return [...users];
}

/** Releases connections that are no longer active, after a reconnect may have missed their revocation. */
export async function reconcileDesktop(active: string[]): Promise<void> {
  for (const authority of desktopUsers()) {
    if (!active.includes(authority)) {
      await releaseDesktop(authority);
    }
  }
}

let permissionRead: Promise<unknown> | undefined;
export async function desktopPermissionStatus(): Promise<unknown> {
  permissionRead ??= readCachedPermissions().finally(() => {
    permissionRead = undefined;
  });
  return await permissionRead;
}
async function readCachedPermissions(): Promise<unknown> {
  // A menu read must never install a tool or request an OS grant.
  const command = cachedBundledTool(agentDesktopTool, ["permissions"]);
  if (!command) {
    return undefined;
  }
  const { stdout } = await execute(command.executable, command.args, {
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return z.object({ data: z.unknown() }).parse(JSON.parse(stdout)).data;
}
