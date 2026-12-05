import { and, asc, eq, gt, isNull, or } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import {
  allowsOperation,
  narrowPermissions,
  defaultPermissions,
} from "../../shared/permissions";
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
      device_permissions: deviceAccounts.permissions,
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
  let permissions = row.device_permissions
    ? narrowPermissions(row.permissions, row.device_permissions)
    : row.permissions;
  if (row.expires_at !== null) {
    permissions = narrowPermissions(permissions, defaultPermissions);
  }
  const folders = rows.flatMap((entry) =>
    entry.folder_path === null
      ? []
      : [{ path: entry.folder_path, mode: entry.folder_mode }]
  );
  const allow = folders.filter((f) => f.mode === "allow").map((f) => f.path);
  const block = folders.filter((f) => f.mode === "block").map((f) => f.path);
  const policy: AccessPolicy = {
    permissions,
    temporary: row.expires_at !== null,
    allow,
    block,
    authority: row.id,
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
