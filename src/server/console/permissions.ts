import { and, eq, inArray, sql } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import type { FolderRules, Permissions } from "../../shared/permissions";
import { changeActivePermissions } from "../connections/permissions";
import { endConnection, endDeviceConnections } from "../connections/state";
import { database } from "../db/client";
import {
  connections,
  deviceFolders,
  deviceAccounts,
  devices,
} from "../db/schema";
import { consoleInputs } from "./contracts";
import { ownedDevice } from "./devices";

export async function addFolder(env: Env, accountId: string, input: unknown) {
  const data = consoleInputs.folder.parse(input);
  const id = crypto.randomUUID();
  const db = database(env);
  const result = await db
    .insert(deviceFolders)
    .select(
      db
        .select({
          id: sql`${id}`.as("id"),
          device_id: sql`${data.deviceId}`.as("device_id"),
          name: sql`${data.name}`.as("name"),
          path: sql`${data.path}`.as("path"),
        })
        .from(devices)
        .where(
          and(
            eq(devices.id, data.deviceId),
            ownedDevice(db, accountId, data.deviceId)
          )
        )
    )
    .run();
  if (result.meta.changes !== 1) {
    throw new ApiError("device_not_found", 404);
  }
  return { id, ...data };
}

async function ownGrant(
  env: Env,
  accountId: string,
  grantId: string,
  folderIds: string[] = []
) {
  const grant = await database(env)
    .select({
      id: connections.id,
      device_id: deviceAccounts.device_id,
      access_expires_at: connections.access_expires_at,
      approved_permissions: connections.approved_permissions,
      approved_folders: connections.approved_folders,
      trust_revision: connections.trust_revision,
      shareable_permissions: deviceAccounts.shareable_permissions,
      shareable_folders: deviceAccounts.shareable_folders,
      foldersValid: sql<number>`NOT EXISTS (
        SELECT 1 FROM json_each(${JSON.stringify(folderIds)}) AS requested
        WHERE NOT EXISTS (
          SELECT 1 FROM ${deviceFolders}
          WHERE ${deviceFolders.id} = requested.value
            AND ${deviceFolders.device_id} = ${connections.device_id}
        )
      )`,
    })
    .from(connections)
    .innerJoin(
      deviceAccounts,
      eq(deviceAccounts.device_id, connections.device_id)
    )
    .where(
      and(eq(connections.id, grantId), eq(deviceAccounts.account_id, accountId))
    )
    .get();
  if (!grant?.id || !grant.device_id) {
    throw new ApiError("connection_not_found", 404);
  }
  if (!grant.foldersValid) {
    throw new ApiError("folder_not_on_device", 400);
  }
  return { ...grant, id: grant.id, device_id: grant.device_id };
}

export async function changePermissions(
  env: Env,
  accountId: string,
  input: unknown
) {
  const data = consoleInputs.permissions.parse(input);
  const grant = await ownGrant(env, accountId, data.grantId, [
    ...data.allow,
    ...data.block,
  ]);
  await changeActivePermissions(
    env,
    grant,
    data.permissions,
    {
      by: "account",
      approved: grant.approved_permissions,
      bound: folderBound(grant),
      paths: await folderPaths(env, grant.device_id, data),
      approvedFolders: grant.approved_folders,
      trustRevision: grant.trust_revision,
    },
    data
  );
  return { saved: true };
}
/**
 * What the account's folder choices are compared with: the rules approved at
 * the machine, or for a grant the account made remotely, the machine's
 * sharing limit. Paths, not folder IDs, so naming another saved folder never
 * reaches further.
 */
function folderBound(grant: {
  approved_permissions: Permissions | null;
  approved_folders: FolderRules;
  trust_revision: number | null;
  shareable_permissions: Permissions | null;
  shareable_folders: FolderRules;
}) {
  if (grant.trust_revision !== null) {
    if (!grant.shareable_permissions) {
      throw new ApiError("local_approval_required", 403);
    }
    return {
      permissions: grant.shareable_permissions,
      folders: grant.shareable_folders,
    };
  }
  if (!grant.approved_permissions) {
    throw new ApiError("connection_inactive", 409);
  }
  return {
    permissions: grant.approved_permissions,
    folders: grant.approved_folders,
  };
}

async function folderPaths(
  env: Env,
  deviceId: string,
  chosen: { allow: string[]; block: string[] }
): Promise<FolderRules> {
  const ids = [...chosen.allow, ...chosen.block];
  const rows = ids.length
    ? await database(env)
        .select({ id: deviceFolders.id, path: deviceFolders.path })
        .from(deviceFolders)
        .where(
          and(
            eq(deviceFolders.device_id, deviceId),
            inArray(deviceFolders.id, ids)
          )
        )
        .all()
    : [];
  const path = (id: string) => {
    const row = rows.find((r) => r.id === id);
    if (!row) {
      throw new ApiError("folder_not_on_device", 400);
    }
    return row.path;
  };
  return { allow: chosen.allow.map(path), block: chosen.block.map(path) };
}

export async function disconnectAgent(
  env: Env,
  accountId: string,
  input: unknown
) {
  const { grantId } = consoleInputs.disconnect.parse(input);
  await ownGrant(env, accountId, grantId);
  await endConnection(env, eq(connections.id, grantId), "revoked", {
    source: "dashboard",
    retrySessions: true,
  });
  return { revoked: true };
}
/** Ends all access on an owned computer, including pending setups. */
export async function disconnectDevice(
  env: Env,
  accountId: string,
  input: unknown
) {
  const { deviceId } = consoleInputs["disconnect-device"].parse(input);
  const revoked = await endDeviceConnections(
    env,
    deviceId,
    ownedDevice(database(env), accountId, deviceId),
    "dashboard"
  );
  if (revoked === null) {
    throw new ApiError("device_not_found", 404);
  }
  return { revoked };
}
