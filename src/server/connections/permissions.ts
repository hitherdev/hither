import type { SQL } from "drizzle-orm";
import { and, eq, exists, gt, inArray, isNull, or, sql } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import {
  describeFileAccess,
  defaultPermissions,
  narrowPermissions,
  permissionsSchema,
} from "../../shared/permissions";
import type { Permissions } from "../../shared/permissions";
import { database } from "../db/client";
import { connections, connectionFolders } from "../db/schema";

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

export async function changeActivePermissions(
  env: Env,
  connection: { id: string; device_id: string; access_expires_at: Date | null },
  chosen: Permissions,
  folders?: FolderChoices,
  expectedPermissions?: Permissions
): Promise<Permissions> {
  const permissions =
    connection.access_expires_at === null
      ? chosen
      : narrowPermissions(defaultPermissions, chosen);
  const db = database(env);
  const live = and(
    eq(connections.id, connection.id),
    eq(connections.device_id, connection.device_id),
    eq(connections.status, "active"),
    or(
      isNull(connections.access_expires_at),
      gt(connections.access_expires_at, new Date())
    )
  );
  const update = db
    .update(connections)
    .set({ permissions })
    .where(
      and(
        live,
        expectedPermissions
          ? eq(connections.permissions, expectedPermissions)
          : undefined
      )
    );
  const [updated] = await db.batch([
    update,
    ...(folders ? replaceFolders(db, connection.id, live, folders) : []),
  ]);
  if (updated.meta.changes !== 1) {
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
  live: SQL | undefined,
  folders: FolderChoices
) {
  const liveGrant = db
    .select({ id: connections.id })
    .from(connections)
    .where(live);
  const remove = db
    .delete(connectionFolders)
    .where(
      and(eq(connectionFolders.connection_id, connectionId), exists(liveGrant))
    );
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
        .where(live)
    )
  );
  return [remove, ...inserts];
}
