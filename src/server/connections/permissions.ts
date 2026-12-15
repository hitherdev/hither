import type { SQL } from "drizzle-orm";
import { and, eq, exists, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { ApiError } from "../../shared/api-error";
import {
  describeFileAccess,
  defaultPermissions,
  narrowPermissions,
  permissionsSchema,
  withinFolders,
  withinPermissions,
} from "../../shared/permissions";
import type { FolderRules, Permissions } from "../../shared/permissions";
import { database } from "../db/client";
import { connections, connectionFolders, deviceFolders } from "../db/schema";

export async function savePermissions(
  env: Env,
  connectionId: string,
  input: unknown
): Promise<Permissions> {
  const parsed = parseSetupPermissions(input);

  const db = database(env);
  const row = await db
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (!row) {
    throw new ApiError("connection_inactive", 409);
  }
  checkLocalOnlySelection(row, parsed.data);
  const limit =
    row.status === "pending" && row.pairing_inspected_at === null
      ? row.requested_permissions
      : row.permissions;
  const permissions = narrowPermissions(limit, parsed.data);
  const updated = await db
    .update(connections)
    .set({ permissions })
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.status, row.status),
        row.pairing_inspected_at === null
          ? isNull(connections.pairing_inspected_at)
          : eq(connections.pairing_inspected_at, row.pairing_inspected_at),
        eq(connections.permissions, row.permissions),
        inArray(connections.status, ["pending", "active"]),
        or(
          isNull(connections.access_expires_at),
          gt(connections.access_expires_at, new Date())
        )
      )
    )
    .returning({ device_id: connections.device_id })
    .get();
  if (!updated) {
    throw new ApiError("connection_inactive", 409);
  }
  if (updated.device_id) {
    await env.DEVICES.getByName(updated.device_id).revokeSessions(connectionId);
  }
  return permissions;
}

/** The five permission rows shown beside local approval. */
export function describeAccess(permissions: Permissions): string {
  return [
    `Files: ${describeFileAccess(permissions) ?? "Off"}`,
    `Terminal: ${permissions.terminal}`,
    `Browser: ${permissions.browser ? "Every tab in the approved profile, after separate approval." : "Off"}`,
    `Desktop: ${permissions.desktop ? "Screen and any app as this user, after a separate question on this computer." : "Off"}`,
    `MCP servers: ${permissions.mcp ? "Configured servers, outside the Terminal sandbox with their saved credentials, after a separate question on this computer." : "Off"}`,
  ].join("\n");
}

function parseSetupPermissions(input: unknown) {
  const parsed = permissionsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_permissions", 400);
  }
  if (parsed.data.terminal === "full") {
    throw new ApiError("full_terminal_requires_local_approval", 400);
  }

  return parsed;
}

/**
 * Desktop and MCP servers are granted only by the local question on the
 * computer. While pending, the setup key may keep what the agent asked for or
 * untick it, but never tick or restore it; the page resends the whole set.
 */
function checkLocalOnlySelection(
  row: Pick<typeof connections.$inferSelect, "status" | "permissions">,
  chosen: Permissions
) {
  for (const capability of ["desktop", "mcp"] as const) {
    if (
      chosen[capability] &&
      (row.status !== "pending" || !row.permissions[capability])
    ) {
      throw new ApiError(`${capability}_requires_local_approval`, 400);
    }
  }
}

/** Compares stored JSON field by field, so key order never matters. */
function samePermissions(column: SQLiteColumn, value: Permissions): SQL {
  return and(
    ...(Object.keys(permissionsSchema.shape) as (keyof Permissions)[]).map(
      (key) => {
        const expected = value[key];
        return sql`json_extract(${column}, ${`$.${key}`}) = ${
          typeof expected === "boolean" ? Number(expected) : expected
        }`;
      }
    )
  )!;
}

/**
 * Who decided a change. The machine sends one only after the person approved
 * any widening there, so it also resets the approved maximum and folder rules.
 * An account can narrow, or restore up to that maximum, never widen past it.
 */
export type DecidedBy =
  | { by: "machine" }
  | {
      by: "account";
      approved: Permissions | null;
      /** The folder rules the machine approved, and the access they bound. */
      bound: { permissions: Permissions; folders: FolderRules };
      /** The chosen folder IDs, resolved to the paths the helper will get. */
      paths: FolderRules;
      /** Guards: the grant's approval and sharing revision as they were read. */
      approvedFolders: FolderRules;
      trustRevision: number | null;
    };

/** Temporary access stays within the defaults; an account stays within approval. */
function allowedPermissions(
  connection: { access_expires_at: Date | null },
  chosen: Permissions,
  decided: DecidedBy
): Permissions {
  if (decided.by === "account") {
    if (!decided.approved) {
      throw new ApiError("connection_inactive", 409);
    }
    if (
      !withinPermissions(decided.approved, chosen) ||
      !withinFolders(
        { permissions: decided.bound.permissions, ...decided.bound.folders },
        { permissions: chosen, ...decided.paths }
      )
    ) {
      throw new ApiError("local_approval_required", 403);
    }
  }
  return connection.access_expires_at === null
    ? chosen
    : narrowPermissions(defaultPermissions, chosen);
}

/** A grant's folder rules as paths, the shape kept beside an approval. */
export function currentFolders(connectionId: SQLiteColumn | string): SQL {
  const paths = (mode: "allow" | "block") => sql`(
    SELECT json_group_array(${deviceFolders.path}) FROM ${connectionFolders}
    JOIN ${deviceFolders} ON ${deviceFolders.id} = ${connectionFolders.folder_id}
    WHERE ${connectionFolders.connection_id} = ${connectionId}
      AND ${connectionFolders.mode} = ${mode})`;
  return sql`json_object('allow', json(${paths("allow")}), 'block', json(${paths("block")}))`;
}

/**
 * Changes a live grant's permissions and, for the account, its folders. The
 * folder writes run first in the same transaction under the update's guard,
 * so a stale or refused change writes nothing.
 */
export async function changeActivePermissions(
  env: Env,
  connection: { id: string; device_id: string; access_expires_at: Date | null },
  chosen: Permissions,
  decided: DecidedBy,
  folders?: FolderChoices,
  expectedPermissions?: Permissions
): Promise<Permissions> {
  const permissions = allowedPermissions(connection, chosen, decided);
  const db = database(env);
  const live = and(
    eq(connections.id, connection.id),
    eq(connections.device_id, connection.device_id),
    eq(connections.status, "active"),
    or(
      isNull(connections.access_expires_at),
      gt(connections.access_expires_at, new Date())
    ),
    // A concurrent change at the machine wins over a stale account edit.
    decided.by === "account"
      ? and(
          samePermissions(connections.approved_permissions, decided.approved!),
          sql`json(${connections.approved_folders}) = json(${JSON.stringify(decided.approvedFolders)})`,
          sql`${connections.trust_revision} IS ${decided.trustRevision}`
        )
      : undefined
  );
  const guard = and(
    live,
    expectedPermissions
      ? samePermissions(connections.permissions, expectedPermissions)
      : undefined
  );
  const update = db
    .update(connections)
    .set(
      decided.by === "machine"
        ? {
            permissions,
            approved_permissions: permissions,
            // The rules in force as the person approved; see deviceConnections.
            approved_folders: sql`${currentFolders(connections.id)}`,
            trust_revision: null,
          }
        : { permissions }
    )
    .where(guard);
  const writes: BatchItem<"sqlite">[] = folders
    ? replaceFolders(db, connection.id, guard, folders)
    : [];
  const [first, ...rest] = writes;
  const results = first
    ? await db.batch([first, ...rest, update])
    : await db.batch([update]);
  const updated = results.at(-1) as D1Result | undefined;
  if (updated?.meta.changes !== 1) {
    throw new ApiError(
      expectedPermissions
        ? "connection_permissions_changed"
        : "connection_inactive",
      409
    );
  }
  await env.DEVICES.getByName(connection.device_id).revokeSessions(
    connection.id
  );
  return permissions;
}

interface FolderChoices {
  allow: string[];
  block: string[];
}
function replaceFolders(
  db: ReturnType<typeof database>,
  connectionId: string,
  guard: SQL | undefined,
  folders: FolderChoices
) {
  const guarded = exists(
    db.select({ id: connections.id }).from(connections).where(guard)
  );
  const remove = db
    .delete(connectionFolders)
    .where(and(eq(connectionFolders.connection_id, connectionId), guarded));
  const blocked = new Set(folders.block);
  const inserts = [...new Set([...folders.allow, ...folders.block])].map((id) =>
    db.insert(connectionFolders).select(
      db
        .select({
          connection_id: sql`${connectionId}`.as("connection_id"),
          folder_id: sql`${id}`.as("folder_id"),
          mode: sql`${blocked.has(id) ? "block" : "allow"}`.as("mode"),
        })
        .from(connections)
        .where(guard)
    )
  );
  return [remove, ...inserts];
}
