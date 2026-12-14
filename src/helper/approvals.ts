import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  folderRulesSchema,
  permissionsSchema,
  withinFolders,
  withinPermissions,
} from "../shared/permissions";
import type { FolderRules, Permissions } from "../shared/permissions";
import type { AccessPolicy } from "../shared/protocol";
import { sharingSchema } from "../shared/sharing";
import type { Sharing } from "../shared/sharing";
import { insidePath, resolvedFolder } from "./policy";
import { stateDir } from "./state";

/**
 * What the person approved at this machine: each connection, and what its
 * account may give other agents. Every call is checked against this copy, so
 * a call the Worker wrongly allows still stops here, folder rules included.
 */
const grantSchema = z.object({
  agentName: z.string(),
  permissions: permissionsSchema,
  /**
   * The folder rules in force when the person approved it here. A call may
   * allow less or block more, never an allowed path outside these or fewer
   * of these blocks, whatever the account changed since.
   */
  folders: folderRulesSchema,
  /** Temporary access ends here, whatever the Worker says. */
  expiresAt: z.number().nullable(),
  /** The MCP servers it may use, or null for every enabled server. */
  mcpServers: z.array(z.string()).nullable(),
});
type Grant = z.infer<typeof grantSchema>;
const recordSchema = z.object({
  grants: z.record(z.string(), grantSchema),
  sharing: sharingSchema.nullable(),
  /**
   * Each shared MCP server's fingerprint when it was shared; it stays here.
   * Absent or different, the account's grants cannot use that server.
   */
  sharedFingerprints: z.record(z.string(), z.string()).optional(),
});
type ApprovalRecord = z.infer<typeof recordSchema>;

const recordPath = () => join(stateDir, "approvals.json");
const empty = (): ApprovalRecord => ({ grants: {}, sharing: null });
let cached: { signature: string; record: ApprovalRecord } | undefined;

// `hither pair` and `hither enroll` write from their own process while the
// helper runs, so a read checks the file's identity before using its copy.
async function signature(): Promise<string> {
  try {
    const info = await stat(recordPath());
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "absent";
    }
    throw error;
  }
}

export async function approvals(): Promise<ApprovalRecord> {
  const current = await signature();
  if (cached?.signature === current) {
    return cached.record;
  }
  // A missing file approves nothing; a damaged one is an error, never a default.
  const record =
    current === "absent"
      ? empty()
      : recordSchema.parse(JSON.parse(await readFile(recordPath(), "utf-8")));
  cached = { signature: current, record };
  return record;
}

// A lock older than this belongs to a writer that died mid-write.
const staleLockMs = 10_000;

/** Holds a lock file other processes also honour while `work` runs. */
async function locked<T>(work: () => Promise<T>): Promise<T> {
  const lock = `${recordPath()}.lock`;
  for (const started = Date.now(); ;) {
    try {
      await (await open(lock, "wx", 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const held = await stat(lock).catch(() => null);
      if (held && Date.now() - held.mtimeMs > staleLockMs) {
        await rm(lock, { force: true });
      } else if (Date.now() - started > staleLockMs * 2) {
        throw new Error("approval_record_busy", { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}

let writing: Promise<unknown> = Promise.resolve();
async function update(change: (record: ApprovalRecord) => void) {
  const apply = async () => {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await locked(async () => await write(change));
  };
  const run = writing.catch(() => null).then(apply);
  writing = run;
  await run;
}

async function write(change: (record: ApprovalRecord) => void) {
  const next = structuredClone(await approvals());
  change(next);
  const temporary = `${recordPath()}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
  await rename(temporary, recordPath());
  cached = undefined;
}

/** Records a connection the person approved here, or the new limit they chose for it. */
export async function recordGrant(grantId: string, grant: Grant) {
  await update((record) => {
    record.grants[grantId] = grant;
  });
}

/** Lasting access the person allowed here for a temporary connection. */
export async function recordLasting(grantId: string) {
  await update((record) => {
    const grant = record.grants[grantId];
    if (grant) {
      grant.expiresAt = null;
    }
  });
}

export async function forgetGrant(grantId: string) {
  await update((record) => {
    record.grants = Object.fromEntries(
      Object.entries(record.grants).filter(([id]) => id !== grantId)
    );
  });
}

export async function forgetAll() {
  await update((record) => {
    record.grants = {};
    record.sharing = null;
    record.sharedFingerprints = {};
  });
}

/** Pairing prepares a revision without replacing the active approval. */
export async function prepareSharing(
  account: string,
  permissions: Permissions | null,
  mcpServers: Sharing["mcpServers"],
  folders: FolderRules
): Promise<Sharing> {
  const current = (await approvals()).sharing;
  return {
    account,
    revision: Math.max(Date.now(), (current?.revision ?? 0) + 1),
    permissions,
    folders,
    mcpServers: permissions?.mcp ? mcpServers : [],
  };
}

export async function commitSharing(
  sharing: Sharing,
  fingerprints: Record<string, string>
): Promise<void> {
  await update((record) => {
    if ((record.sharing?.revision ?? 0) >= sharing.revision) {
      throw new Error("machine_limit_changed");
    }
    record.sharing = sharing;
    record.sharedFingerprints = Object.fromEntries(
      sharing.mcpServers.flatMap(({ id }) =>
        fingerprints[id] ? [[id, fingerprints[id]]] : []
      )
    );
  });
}

/** Changes and Stop apply locally even if the machine is offline. */
export async function recordSharing(
  account: string,
  permissions: Permissions | null,
  mcpServers: Sharing["mcpServers"],
  folders: FolderRules,
  fingerprints: Record<string, string> = {}
): Promise<Sharing> {
  const sharing = await prepareSharing(
    account,
    permissions,
    mcpServers,
    folders
  );
  await commitSharing(sharing, fingerprints);
  return sharing;
}

// A temporary grant may outlive its deadline here only by clock drift.
const clockSlackMs = 60_000;

/**
 * Refuses a call whose authority this machine never approved, approved for
 * less, or approved for an account or sharing revision it no longer trusts.
 */
export async function checkApproval(policy: AccessPolicy): Promise<void> {
  const record = await approvals();
  const { trust, permissions } = policy;
  // No list means every server, so MCP access must name the servers it uses.
  const servers = permissions.mcp ? (policy.mcpServers ?? null) : [];
  const allowed = trust
    ? trusted(record.sharing, trust)
    : approvedHere(record.grants[policy.authority], policy.temporary === true);
  if (
    !withinPermissions(allowed.permissions, permissions) ||
    !(await withinApprovedFolders(allowed, policy)) ||
    (allowed.mcpServers !== null &&
      (servers === null ||
        !servers.every((id) => allowed.mcpServers!.includes(id))))
  ) {
    throw new Error("exceeds_local_approval");
  }
}

/** The account's limit, only at the account and revision this machine trusts. */
function trusted(
  sharing: Sharing | null,
  trust: NonNullable<AccessPolicy["trust"]>
) {
  if (
    !sharing?.permissions ||
    sharing.account !== trust.account ||
    sharing.revision !== trust.revision
  ) {
    throw new Error("local_approval_required");
  }
  return {
    permissions: sharing.permissions,
    folders: sharing.folders,
    mcpServers: sharing.mcpServers.map((server) => server.id),
  };
}

/**
 * Compares the call's folder rules with the approved ones as this machine
 * resolves them, so a link or another spelling of a path never widens them.
 */
async function withinApprovedFolders(
  approved: { permissions: Permissions; folders: FolderRules },
  policy: AccessPolicy
): Promise<boolean> {
  const bound = { permissions: approved.permissions, ...approved.folders };
  const chosen = {
    permissions: policy.permissions,
    allow: policy.allow,
    block: policy.block,
  };
  if (bound.allow.length === 0 && bound.block.length === 0) {
    return withinFolders(bound, chosen);
  }
  const paths = [
    ...new Set([
      ...bound.allow,
      ...bound.block,
      ...chosen.allow,
      ...chosen.block,
    ]),
  ];
  const resolved = new Map(
    await Promise.all(
      paths.map(async (path) => [path, await resolvedFolder(path)] as const)
    )
  );
  return withinFolders(bound, chosen, (path, root) =>
    insidePath(resolved.get(path)!, resolved.get(root)!)
  );
}

function approvedHere(grant: Grant | undefined, temporary: boolean) {
  if (!grant) {
    throw new Error("local_approval_required");
  }
  if (
    grant.expiresAt !== null &&
    (!temporary || Date.now() > grant.expiresAt + clockSlackMs)
  ) {
    throw new Error("local_approval_expired");
  }
  return grant;
}
