import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";

import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

import { defaultPermissions } from "../../shared/permissions";
import type { FolderScope } from "../../shared/permissions";
import type { AccessPolicy } from "../../shared/protocol";
import {
  envTemplateSuffixes,
  privatePaths,
  secretEnvFiles,
} from "../default-blocks";
import { stopHelper } from "../shutdown";

/**
 * Terminal commands run inside Anthropic's sandbox-runtime unless the person
 * chose full access. Seatbelt enforces it on macOS and bubblewrap on Linux.
 */
export type SandboxPlan =
  | { mode: "full" }
  | { mode: "sandboxed"; customConfig: SandboxConfig };
type SandboxConfig = NonNullable<
  Parameters<typeof SandboxManager.wrapWithSandbox>[2]
>;

const home = homedir();
const inHome = (...paths: string[]) => paths.map((path) => join(home, path));

/** Startup files and the helper itself cannot be changed from Terminal. */
export const protectedPaths = [
  ...inHome(
    ".zlogin",
    ".zlogout",
    ".bash_login",
    ".bash_logout",
    ".config/git",
    ".local/bin",
    "bin",
    ".config/environment.d",
    ".zshrc",
    ".zprofile",
    ".zshenv",
    ".bashrc",
    ".bash_profile",
    ".profile",
    ".config/fish",
    ".config/autostart",
    ".config/systemd",
    ".local/share/hither",
    "Library/LaunchAgents"
  ),
  ...(platform() === "darwin"
    ? ["/Applications/Hither.app", ...inHome("Applications/Hither.app")]
    : inHome(".local/share/applications/hither.desktop")),
];

const explanation =
  "Terminal runs in a sandbox: it reads where file tools can read, writes only where file tools can write plus the temp folder, reaches public internet hostnames, and blocks .env files, known credential and browser folders, and local and private network addresses. Secrets stored elsewhere may still be readable.";

type PathRule = string | { path: string; literal: true };

export async function sandboxPlan(
  policy: AccessPolicy | undefined,
  cwd = home
): Promise<SandboxPlan> {
  if (policy?.permissions.terminal === "full") {
    return { mode: "full" };
  }
  const { read, write } = policy?.permissions ?? defaultPermissions;
  const allow = (policy?.allow ?? []).map(local);
  const block = (policy?.block ?? []).map(local);
  const env = await envFileRules([cwd, ...allow]);
  const reads = readRules(read, allow);
  return {
    mode: "sandboxed",
    customConfig: {
      filesystem: {
        denyRead: [...privatePaths, ...block, ...env.deny, ...reads.deny],
        allowRead: [...env.allow, ...reads.allow],
        allowWrite: [...writable(write, allow), tmpdir(), "/tmp"],
        denyWrite: [...protectedPaths, ...privatePaths, ...block],
      },
    },
  };
}

/**
 * A narrowed read scope hides the home folder but keeps its dot-folders, where
 * shells and installed tools live; private ones stay denied because a deeper
 * deny wins over a broader allow.
 */
function readRules(read: FolderScope, allow: string[]) {
  if (read === "all") {
    return { deny: [], allow: [] };
  }
  return {
    deny: [home],
    allow: [join(home, ".*"), ...(read === "selected" ? allow : [])],
  };
}

function writable(write: FolderScope, allow: string[]): string[] {
  if (write === "all") {
    return [home];
  }
  return write === "selected" ? allow : [];
}

/**
 * Seatbelt matches globs at access time. Bubblewrap lists folders to expand
 * globs on every command, seconds over a large home, so on Linux the helper
 * finds `.env` files itself: deep in the command's and allowed folders, two
 * levels in home.
 */
async function envFileRules(
  folders: string[]
): Promise<{ deny: PathRule[]; allow: PathRule[] }> {
  if (platform() === "darwin") {
    return {
      deny: ["/**/.env", "/**/.env.*"],
      allow: envTemplateSuffixes.map((suffix) => `/**/.env.${suffix}`),
    };
  }
  const found = await Promise.all(
    [...new Set([home, ...folders])].map(
      async (root) => await secretEnvFiles(root, root === home ? 2 : 6)
    )
  );
  return {
    deny: found.flat().map((path) => ({ path, literal: true as const })),
    allow: [],
  };
}

function local(path: string) {
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export const sandboxNetwork = {
  allowedDomains: [],
  deniedDomains: ["localhost", "*.localhost"],
  deniedResolvedAddresses: [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
    "198.18.0.0/15",
    "fec0::/10",
  ],
};

export function allowSandboxHost({ host }: { host: string }): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  return (
    normalized !== "localhost" &&
    !normalized.endsWith(".localhost") &&
    !isIP(normalized.replaceAll(/^\[|\]$/g, ""))
  );
}

let ready: Promise<void> | null = null;

/** Starts the filtering proxies once per helper process. */
async function initialize(): Promise<void> {
  ready ??= start().catch((error: unknown) => {
    ready = null;
    throw error;
  });
  return await ready;
}

async function start() {
  const reason = unavailableReason();
  if (reason) {
    throw new Error(`terminal_sandbox_unavailable: ${reason}`);
  }
  await SandboxManager.initialize(
    {
      network: sandboxNetwork,
      filesystem: {
        denyRead: privatePaths,
        allowWrite: [tmpdir()],
        denyWrite: [...protectedPaths, ...privatePaths],
      },
    },
    // Literal addresses bypass the runtime's DNS guard. Require a hostname;
    // the runtime checks its resolved address at the actual connection.
    async (request) => allowSandboxHost(request),
    false
  );
  // The runtime's cleanup listeners replace Node's default exit on these
  // signals; keep stopping the helper working.
  process.once("SIGTERM", () => stopHelper(143));
  process.once("SIGINT", () => stopHelper(130));
}

function unavailableReason(): string | null {
  if (
    ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].some(
      (key) => process.env[key]
    )
  ) {
    return "unset the helper's HTTP_PROXY and HTTPS_PROXY settings to enforce sandbox network isolation.";
  }
  if (platform() === "win32") {
    return "Windows sandboxing is not supported yet. Ask the person to enable full Terminal access for this connection, or use file tools.";
  }
  if (!SandboxManager.isSupportedPlatform()) {
    return "this operating system has no supported sandbox.";
  }
  const check = SandboxManager.checkDependencies();
  if (check.errors.length) {
    return `${check.errors.join("; ")}. On Linux install bubblewrap, socat and ripgrep.`;
  }
  return platform() === "linux" ? linuxNamespaceProblem() : null;
}

let namespaceProbe: string | null | undefined;

/** Ubuntu 24.04+ blocks bubblewrap's namespaces unless AppArmor allows it. */
function linuxNamespaceProblem(): string | null {
  if (namespaceProbe !== undefined) {
    return namespaceProbe;
  }
  const probe = spawnSync(
    "bwrap",
    ["--unshare-net", "--ro-bind", "/", "/", "true"],
    { encoding: "utf-8", timeout: 10_000 }
  );
  namespaceProbe =
    probe.status === 0
      ? null
      : `bubblewrap cannot create a sandbox (${(probe.stderr || "unknown error").trim()}). On Ubuntu 24.04 or newer, an administrator must add an AppArmor profile that grants /usr/bin/bwrap the userns permission.`;
  return namespaceProbe;
}

export interface SandboxedCommand {
  command: string;
  commandId: string;
}

export async function wrapCommand(
  command: string,
  shell: string,
  plan: Extract<SandboxPlan, { mode: "sandboxed" }>
): Promise<SandboxedCommand> {
  await initialize();
  const commandId = randomBytes(16).toString("base64url");
  return {
    command: await SandboxManager.wrapWithSandbox(
      command,
      shell,
      plan.customConfig,
      undefined,
      { commandId, commandText: command }
    ),
    commandId,
  };
}

const connectionFailures = [
  /connection refused/i,
  /could(?:n't| not) connect/i,
  /failed to connect/i,
  /network (?:is )?unreachable/i,
  /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/i,
];
const destinations =
  /\blocalhost\b|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\]|(?<![\da-f:])::1\b|(?<![\da-f:])(?:[\da-f]{0,4}:){2,}[\da-f]{0,4}/gi;

// The runtime refuses loopback and link-local itself; the rest is our deny list.
const privateNetworks = new BlockList();
for (const range of [
  "127.0.0.0/8",
  "169.254.0.0/16",
  "::1/128",
  "fe80::/10",
  ...sandboxNetwork.deniedResolvedAddresses,
]) {
  const [address, prefix] = range.split("/");
  if (!address) {
    continue;
  }
  privateNetworks.addSubnet(
    address,
    Number(prefix),
    isIP(address) === 6 ? "ipv6" : "ipv4"
  );
}

function privateDestination(address: string): boolean {
  const host = address.toLowerCase().replaceAll(/^\[|\]$/g, "");
  if (host === "localhost") {
    return true;
  }
  const family = isIP(host);
  if (!family) {
    return false;
  }
  return privateNetworks.check(host, family === 6 ? "ipv6" : "ipv4");
}

/** Namespace failures bypass the runtime proxy's violation recorder. */
function localNetworkRefusals(stderr: string): string[] {
  return stderr.split("\n").flatMap((line) => {
    if (!connectionFailures.some((pattern) => pattern.test(line))) {
      return [];
    }
    return [...line.matchAll(destinations)].flatMap((match) => {
      if (!privateDestination(match[0])) {
        return [];
      }
      const rest = line.slice(match.index + match[0].length);
      const port = /^(?::|\s+port\s+)(\d+)/i.exec(rest)?.[1];
      return [
        `Refused network address ${match[0]}${port ? ` port ${port}` : ""}: sandboxed Terminal blocks local and private addresses.`,
      ];
    });
  });
}

/** Adds the runtime's record of blocked access, so the agent can explain it. */
export function describeBlocks(
  commandId: string,
  stderr: string,
  policy?: AccessPolicy
) {
  const notice =
    explanation +
    (policy?.temporary
      ? " Full Terminal access requires a signed-in connection."
      : " The person can switch this connection to full Terminal access in the dashboard.");
  const runtimeStderr = SandboxManager.annotateStderrWithSandboxFailures(
    commandId,
    stderr
  );
  const refusals = localNetworkRefusals(stderr);
  const annotated = refusals.length
    ? `${runtimeStderr}
<sandbox_violations>
${refusals.join("\n")}
</sandbox_violations>`
    : runtimeStderr;
  const blocked = annotated !== stderr;
  return {
    stderr: annotated,
    sandbox: {
      mode: "sandboxed" as const,
      blocked,
      explanation: blocked
        ? `${notice} The lines in <sandbox_violations> show what was refused.`
        : notice,
    },
  };
}

export function sandboxAvailable(): boolean {
  return unavailableReason() === null && existsSync(tmpdir());
}

/** Stops the filtering proxies so a short-lived process can exit. */
export async function stopSandbox(): Promise<void> {
  if (!ready) {
    return;
  }
  ready = null;
  await SandboxManager.reset();
}
