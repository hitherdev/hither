import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import {
  allowsOperation,
  narrowPermissions,
  defaultPermissions,
} from "../../shared/permissions";
import type { Permissions } from "../../shared/permissions";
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
import { epochMs } from "../db/wire";

export type { AccessPolicy } from "../../shared/protocol";

/** Apply the same machine and temporary-access limits on calls and reconnects. */
export function effectivePermissions(row: {
  permissions: Permissions;
  device_permissions: Permissions | null;
  expires_at: Date | null;
}) {
  const allowed = row.device_permissions
    ? narrowPermissions(row.permissions, row.device_permissions)
    : row.permissions;
  return row.expires_at === null
    ? allowed
    : narrowPermissions(allowed, defaultPermissions);
}

export async function activePolicy(env: Env, actor: Actor, deviceId: string) {
  return requirePolicy(await loadPolicy(env, actor, deviceId));
}

export function requirePolicy(access: ReturnType<typeof policyFromRows>) {
  if (access === null || access === "ambiguous") {
    throw new ApiError("permission_required", 403);
  }
  return access;
}

export async function loadPolicy(env: Env, actor: Actor, deviceId?: string) {
  const checkedAt = Date.now();
  return policyFromRows(
    await policyQuery(env, actor.agentId, deviceId).orderBy(
      asc(connectionFolders.folder_id)
    ),
    checkedAt
  );
}

/** Limit machines before joining folders so one grant can have many rules. */
export function policyQuery(
  env: Env,
  agentId: string | SQL,
  deviceId?: string
) {
  const db = database(env);
  const selected = db
    .select({
      id: connections.id,
      device_id: connections.device_id,
      expires_at: connections.access_expires_at,
      approved_at: connections.approved_at,
      permissions: connections.permissions,
    })
    .from(connections)
    .innerJoin(devices, eq(devices.id, connections.device_id))
    .where(
      and(
        activeConnection({ agentId }),
        deviceId ? eq(connections.device_id, deviceId) : undefined
      )
    )
    .limit(deviceId ? 1 : 2)
    .as("selected_connections");
  return db
    .select({
      id: selected.id,
      device_id: selected.device_id,
      expires_at: selected.expires_at,
      approved_at: selected.approved_at,
      permissions: selected.permissions,
      // Both permission columns must have distinct names in a subquery.
      device_permissions: sql`${deviceAccounts.permissions}`
        .mapWith(deviceAccounts.permissions)
        .as("device_permissions"),
      folder_id: connectionFolders.folder_id,
      folder_path: deviceFolders.path,
      folder_mode: connectionFolders.mode,
    })
    .from(selected)
    .leftJoin(deviceAccounts, eq(deviceAccounts.device_id, selected.device_id))
    .leftJoin(
      connectionFolders,
      eq(connectionFolders.connection_id, selected.id)
    )
    .leftJoin(deviceFolders, eq(deviceFolders.id, connectionFolders.folder_id));
}

export function policyFromRows(
  rows: Awaited<ReturnType<typeof policyQuery>>,
  checkedAt: number
) {
  const [row] = rows;
  if (!row?.id) {
    return null;
  }
  if (rows.some((entry) => entry.id !== row.id)) {
    return "ambiguous";
  }
  const folders = rows.flatMap((entry) =>
    entry.folder_path === null
      ? []
      : [{ path: entry.folder_path, mode: entry.folder_mode }]
  );
  const allow = folders.filter((f) => f.mode === "allow").map((f) => f.path);
  const block = folders.filter((f) => f.mode === "block").map((f) => f.path);
  const policy: AccessPolicy = {
    permissions: effectivePermissions(row),
    temporary: row.expires_at !== null,
    allow,
    block,
    authority: row.id,
  };
  return {
    checkedAt,
    deviceId: row.device_id!,
    policy,
    grant: {
      id: row.id,
      expires_at: epochMs(row.expires_at),
      approved_at: epochMs(row.approved_at),
    },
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
  /**
   * The stored MCP client metadata, read with the token so an unchanged
   * identity needs no write. Absent when the caller didn't read it.
   */
  stored?: StoredIdentity;
  /** Initial MCP routing only. Rechecks always read the current policy. */
  initialPolicy?: {
    deviceId?: string;
    access: ReturnType<typeof policyFromRows>;
  };
}

interface StoredIdentity {
  clientName: string | null;
  clientVersion: string | null;
  /** Epoch ms. */
  lastSeenAt: number | null;
}

export function activeConnection(actor: { agentId: string | SQL }) {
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
