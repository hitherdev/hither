import { and, asc, eq, gt, isNull, or } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import {
  allowsOperation,
  narrowPermissions,
  defaultPermissions,
  noFolderRules,
  withinFolders,
} from "../../shared/permissions";
import type { FolderRules, Permissions } from "../../shared/permissions";
import type { Client } from "../../shared/product-events";
import type { AccessPolicy } from "../../shared/protocol";
import { database } from "../db/client";
import {
  connections,
  devices,
  deviceAccounts,
  connectionFolders,
  deviceFolders,
} from "../db/schema";
import type { SharedServer } from "../db/schema";
import { epochMs } from "../db/wire";

export type { AccessPolicy } from "../../shared/protocol";

export async function policyFor(
  env: Env,
  grantId: string
): Promise<AccessPolicy> {
  const { policy } = requirePolicy(
    await loadPolicy(env, eq(connections.id, grantId))
  );
  return policy;
}

export async function activePolicy(env: Env, actor: Actor, deviceId: string) {
  return requirePolicy(
    await loadPolicy(
      env,
      and(activeConnection(actor), eq(connections.device_id, deviceId))!
    )
  );
}

function requirePolicy(access: Awaited<ReturnType<typeof loadPolicy>>) {
  if (access === null || access === "ambiguous") {
    throw new ApiError("permission_required", 403);
  }
  return access;
}

export async function implicitPolicy(env: Env, actor: Actor) {
  return await loadPolicy(env, activeConnection(actor), 2);
}

async function loadPolicy(env: Env, match: ReturnType<typeof eq>, limit = 1) {
  const db = database(env);
  const selected = db
    .select({
      id: connections.id,
      device_id: connections.device_id,
      expires_at: connections.access_expires_at,
      approved_at: connections.approved_at,
      permissions: connections.permissions,
      approved: connections.approved_permissions,
      approved_folders: connections.approved_folders,
      mcp_servers: connections.mcp_servers,
      trust_revision: connections.trust_revision,
    })
    .from(connections)
    .innerJoin(devices, eq(devices.id, connections.device_id))
    .where(match)
    .limit(limit)
    .as("selected_connections");
  const rows = await db
    .select({
      id: selected.id,
      device_id: selected.device_id,
      expires_at: selected.expires_at,
      approved_at: selected.approved_at,
      permissions: selected.permissions,
      approved: selected.approved,
      approved_folders: selected.approved_folders,
      mcp_servers: selected.mcp_servers,
      trust_revision: selected.trust_revision,
      device_permissions: deviceAccounts.permissions,
      account_id: deviceAccounts.account_id,
      shareable: deviceAccounts.shareable_permissions,
      shareable_mcp: deviceAccounts.shareable_mcp,
      shareable_folders: deviceAccounts.shareable_folders,
      sharing_revision: deviceAccounts.trust_revision,
      folder_path: deviceFolders.path,
      folder_mode: connectionFolders.mode,
    })
    .from(selected)
    .leftJoin(deviceAccounts, eq(deviceAccounts.device_id, selected.device_id))
    .leftJoin(
      connectionFolders,
      eq(connectionFolders.connection_id, selected.id)
    )
    .leftJoin(deviceFolders, eq(deviceFolders.id, connectionFolders.folder_id))
    .orderBy(asc(deviceFolders.id));
  const [row] = rows;
  if (!row?.id) {
    return null;
  }
  if (rows.some((entry) => entry.id !== row.id)) {
    return "ambiguous";
  }
  const bounds = grantBounds(row);
  if (!bounds) {
    return null;
  }
  const permissions = effectivePermissions(row, bounds.max);
  const { allow, block } = folderRules(rows);
  // Folder rules an account changed past what the machine approved, by path,
  // stop the grant rather than reach further; the helper checks this too.
  if (!withinFolders(bounds.folders, { permissions, allow, block })) {
    return null;
  }
  const policy: AccessPolicy = {
    permissions,
    temporary: row.expires_at !== null,
    allow,
    block,
    authority: row.id,
    ...(bounds.mcpServers ? { mcpServers: bounds.mcpServers } : {}),
    ...(bounds.trust ? { trust: bounds.trust } : {}),
  };
  return {
    deviceId: row.device_id!,
    policy,
    grant: {
      id: row.id,
      expires_at: epochMs(row.expires_at),
      approved_at: epochMs(row.approved_at),
    },
  };
}
/** The grant narrowed by its approval, the machine's maximum and any expiry. */
function effectivePermissions(
  row: {
    permissions: Permissions;
    device_permissions: Permissions | null;
    expires_at: Date | null;
  },
  max: Permissions
): Permissions {
  let permissions = narrowPermissions(max, row.permissions);
  if (row.device_permissions) {
    permissions = narrowPermissions(row.device_permissions, permissions);
  }
  return row.expires_at === null
    ? permissions
    : narrowPermissions(permissions, defaultPermissions);
}
function folderRules(
  rows: { folder_path: string | null; folder_mode: "allow" | "block" | null }[]
): FolderRules {
  const paths = (mode: "allow" | "block") =>
    rows.flatMap((r) =>
      r.folder_path !== null && r.folder_mode === mode ? [r.folder_path] : []
    );
  return { allow: paths("allow"), block: paths("block") };
}
/**
 * The most a grant may reach: what the machine approved, and for a grant its
 * account made remotely, the machine's current sharing limit at the same
 * revision. Null when that authority is gone or obsolete.
 */
function grantBounds(row: {
  permissions: Permissions;
  approved: Permissions | null;
  approved_folders: FolderRules;
  mcp_servers: string[] | null;
  trust_revision: number | null;
  account_id: string | null;
  shareable: Permissions | null;
  shareable_mcp: SharedServer[] | null;
  shareable_folders: FolderRules | null;
  sharing_revision: number | null;
}) {
  if (!row.approved) {
    return null;
  }
  if (row.trust_revision === null) {
    return {
      max: row.approved,
      folders: { permissions: row.approved, ...row.approved_folders },
      mcpServers: row.mcp_servers ?? undefined,
      trust: undefined,
    };
  }
  if (
    !row.account_id ||
    !row.shareable ||
    row.sharing_revision !== row.trust_revision
  ) {
    return null;
  }
  const shared = new Set((row.shareable_mcp ?? []).map((s) => s.id));
  return {
    max: narrowPermissions(row.shareable, row.approved),
    // What the machine shared bounds the folders, not the account's own pick.
    folders: {
      permissions: row.shareable,
      ...(row.shareable_folders ?? noFolderRules),
    },
    mcpServers: (row.mcp_servers ?? []).filter((id) => shared.has(id)),
    trust: { account: row.account_id, revision: row.trust_revision },
  };
}
export function requireOperation(policy: AccessPolicy, operation: string) {
  if (!allowsOperation(policy.permissions, operation)) {
    throw new ApiError("device_operation_not_allowed", 403);
  }
}

export interface Actor {
  kind?: "account" | "anonymous_oauth";
  agentId: string;
  /** The agent's self-declared client, folded into an analytics label. */
  client?: Client;
}

export function activeConnection(actor: Actor) {
  return and(
    eq(connections.agent_id, actor.agentId),
    isNull(devices.removed_at),
    eq(connections.status, "active"),
    or(
      isNull(connections.access_expires_at),
      gt(connections.access_expires_at, new Date())
    )
  )!;
}
