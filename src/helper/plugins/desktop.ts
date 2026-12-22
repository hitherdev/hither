import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import type { AccessPolicy } from "../../shared/protocol";
import {
  isSnapshotToolName,
  truncateSnapshotResult,
} from "../../shared/snapshot-truncation";
import { toolDirectory } from "../release";
import { BundledMcp } from "./bundled-mcp";
import {
  acquireDesktop,
  releaseController,
  setDesktopStop,
} from "./desktop-control";
import type { DesktopControl } from "./desktop-control";
import { DesktopGrants } from "./desktop-grants";
import { CursorOverlay } from "./desktop-overlay";

const execute = promisify(execFile);

// scripts/stage-tools.mjs ships the matching binary and companion per target.
const binaries: Partial<Record<string, string>> = {
  "darwin-arm64": "agent-desktop-darwin-arm64",
  "darwin-x64": "agent-desktop-darwin-x64",
  "linux-arm64": "agent-desktop-linux-arm64",
  "linux-x64": "agent-desktop-linux-x64",
  "win32-arm64": "agent-desktop-win32-arm64.exe",
  "win32-x64": "agent-desktop-win32-x64.exe",
};

/** The bundled desktop tool, or undefined when this platform or install has none. */
function agentDesktop(): string | undefined {
  const key = `${process.platform}-${process.arch}`;
  const name = binaries[key];
  if (!name) {
    return undefined;
  }
  const path = join(toolDirectory("agent-desktop"), "bin", name);
  return existsSync(path) ? path : undefined;
}

function requireAgentDesktop(): string {
  const path = agentDesktop();
  if (!path) {
    if (!binaries[`${process.platform}-${process.arch}`]) {
      throw new Error(
        `desktop_platform_unsupported: ${process.platform}-${process.arch}`
      );
    }
    throw new Error(
      "desktop_tool_missing: This Hither installation is incomplete. Install Hither again from the setup page."
    );
  }
  return path;
}

async function runAgentDesktop(args: string[]): Promise<string> {
  const { stdout } = await execute(requireAgentDesktop(), args, {
    timeout: 45_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

function runAgentDesktopNow(args: string[]): void {
  const executable = agentDesktop();
  if (!executable) {
    return;
  }
  spawnSync(executable, args, {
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
  return {
    executable: requireAgentDesktop(),
    args: session ? ["mcp", "--session", session] : ["mcp"],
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
  // Desktop access covers this screen. Sandboxes install software on the
  // machine and keep running after access ends.
  if (name.startsWith("desktop_sandbox_")) {
    throw new Error(
      "desktop_sandbox_not_allowed: Desktop access doesn't include creating or running sandboxes."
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
  () => agentDesktop()
);

const unchecked: DesktopControl = {
  admit: () => {
    /* Local callers act as the person; listing reads nothing on screen. */
  },
  confirm: () => {
    /* Nothing to confirm. */
  },
};

async function controlFor(
  name: string,
  policy?: AccessPolicy
): Promise<DesktopControl> {
  if (!policy) {
    return unchecked;
  }
  const control =
    name === "tools/list" ? unchecked : await acquireDesktop(policy.authority);
  users.add(policy.authority);
  return control;
}

function checkRevocation(policy?: AccessPolicy): void {
  if (!policy) {
    return;
  }
  const cutoff = Math.max(
    revokedBefore,
    revocations.get(policy.authority) ?? 0
  );
  if (cutoff && (policy.checkedAt ?? 0) <= cutoff) {
    throw new Error("connection_policy_changed");
  }
}

export async function callDesktop(
  args: Record<string, unknown>,
  policy?: AccessPolicy
): Promise<unknown> {
  const name = z.string().parse(args.name);
  await checkDesktop(name);
  checkRevocation(policy);
  // Listing tools reads nothing on screen; every other call takes control.
  const control = await controlFor(name, policy);
  try {
    // Startup can take a while: Stop, revocation or a handover in that time
    // must stop the call before it reaches the server, not after.
    const result = await desktop.call(name, args.arguments, () => {
      checkRevocation(policy);
      control.admit();
    });
    control.confirm();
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
  releaseController(authority);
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

// Stop ends the session for everyone, releasing held inputs with the server.
setDesktopStop(async () => {
  users.clear();
  await desktop.stop();
});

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
  // A menu read must never request an OS grant.
  const executable = agentDesktop();
  if (!executable) {
    return undefined;
  }
  const { stdout } = await execute(executable, ["permissions"], {
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return z.object({ data: z.unknown() }).parse(JSON.parse(stdout)).data;
}
