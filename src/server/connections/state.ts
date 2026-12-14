import { and, eq, gt, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { Permissions } from "../../shared/permissions";
import type { EndedSource } from "../../shared/product-events";
import { track } from "../analytics/analytics";
import type { Milestone } from "../analytics/analytics";
import { database } from "../db/client";
import { connections, devices } from "../db/schema";
import type { PendingEvent } from "../events/catalog";
import { extensionGraceMs } from "./timings";

export type EndedReason = NonNullable<
  typeof connections.$inferSelect.ended_reason
>;

type Deadlines = Pick<
  typeof connections.$inferSelect,
  "status" | "setup_expires_at" | "access_expires_at"
>;
export function connectionDeadline(row: Deadlines): Date | null {
  return row.status === "pending"
    ? row.setup_expires_at
    : row.access_expires_at;
}

export function connectionAtTime<
  T extends Deadlines & {
    ended_reason: EndedReason | null;
  },
>(row: T, now = Date.now()): T {
  const deadline = connectionDeadline(row);
  if (row.status === "ended" || deadline === null || deadline.getTime() > now) {
    return row;
  }
  return { ...row, status: "ended", ended_reason: "expired" };
}

const connectionMoves = {
  approve_request: { from: ["pending"], to: "active" },
  decline_request: { from: ["pending", "ended"], to: "ended" },
  expire_request: { from: ["pending"], to: "ended" },
  expire_connection: { from: ["active"], to: "ended" },
  extend_connection: { from: ["active", "ended"], to: "active" },
  end_connection: { from: ["pending", "active", "ended"], to: "ended" },
} as const;

type Move =
  | { move: "approve_request"; deviceId: string; permissions: Permissions }
  | { move: "decline_request"; reason: "denied" | "cancelled" }
  | { move: "expire_request" }
  | { move: "expire_connection"; replacing?: boolean }
  | { move: "extend_connection" }
  | { move: "end_connection"; reason: "revoked" | "computer_removed" };

const expired = and(
  eq(connections.status, "ended"),
  eq(connections.ended_reason, "expired")
);
const clearExtension = {
  extension_requested_at: null,
  extension_requested_by_account: null,
};

export function extendableConnection() {
  return and(
    isNotNull(connections.approved_at),
    gt(
      connections.access_expires_at,
      sql`CAST(unixepoch('subsec')*1000 AS INTEGER)-${extensionGraceMs}`
    ),
    or(eq(connections.status, "active"), expired)
  );
}

function moveGuard(details: Move, now: Date) {
  switch (details.move) {
    case "approve_request": {
      return gt(connections.setup_expires_at, now);
    }
    case "decline_request": {
      // A setup key can cancel a request even if the expiry sweep already ran.
      return details.reason === "denied"
        ? and(
            eq(connections.status, "pending"),
            gt(connections.setup_expires_at, now)
          )
        : or(
            eq(connections.status, "pending"),
            and(expired, sql`${connections.approved_at} IS NULL`)
          );
    }
    case "expire_request": {
      return lte(connections.setup_expires_at, now);
    }
    case "expire_connection": {
      return lte(connections.access_expires_at, now);
    }
    case "extend_connection": {
      return extendableConnection();
    }
    case "end_connection": {
      // Revocation during the grace period prevents subsequent extension.
      return or(inArray(connections.status, ["pending", "active"]), expired);
    }
    default: {
      throw new Error("Unknown connection move");
    }
  }
}

function moveFields(details: Move, now: Date) {
  switch (details.move) {
    case "approve_request": {
      return {
        device_id: details.deviceId,
        approved_at: now,
        pairing_used_at: now,
        setup_expires_at: null,
        permissions: details.permissions,
        // The helper calls this only after the person approved at the machine.
        approved_permissions: details.permissions,
      };
    }
    case "expire_request": {
      return {
        ended_reason: "expired" as const,
        ended_at: connections.setup_expires_at,
      };
    }
    case "expire_connection": {
      // The sweep leaves the request available during the extension grace period.
      if (!details.replacing) {
        return {
          ended_reason: "expired" as const,
          ended_at: connections.access_expires_at,
        };
      }
      return {
        ...clearExtension,
        ended_reason: "expired" as const,
        ended_at: now,
      };
    }
    case "extend_connection": {
      return {
        ...clearExtension,
        extension_cooldown_started_at: now,
        ended_reason: null,
        ended_at: null,
        access_expires_at: null,
      };
    }
    case "decline_request":
    case "end_connection": {
      return {
        ...clearExtension,
        extension_cooldown_started_at: null,
        ended_reason: details.reason,
        ended_at: now,
      };
    }
    default: {
      throw new Error("Unknown connection move");
    }
  }
}

export interface MovedConnection {
  id: string | null;
  agent_id: string;
  device_id: string | null;
  status: "pending" | "active" | "ended";
  ended_reason: EndedReason | null;
}

const movedColumns = {
  id: connections.id,
  agent_id: connections.agent_id,
  device_id: connections.device_id,
  status: connections.status,
  ended_reason: connections.ended_reason,
};

// Also used as a batch statement when the move must commit with another write.
export function moveConnection(
  env: Env,
  details: Move,
  which?: SQL,
  now = new Date()
) {
  const { from, to } = connectionMoves[details.move];
  return database(env)
    .update(connections)
    .set({ ...moveFields(details, now), status: to })
    .where(
      and(inArray(connections.status, from), moveGuard(details, now), which)
    )
    .returning(movedColumns);
}

/**
 * Emits connection.changed for each row a move returned. Runs after the move
 * commits and sessions are revoked, and never throws: AgentEvents rechecks
 * connection state in D1 before delivering, so a lost emit can't leak work.
 */
export async function connectionsMoved(
  env: Env,
  rows: MovedConnection[],
  activeReason: "approved" | "extended" = "approved"
): Promise<void> {
  const now = Date.now();
  await Promise.all(
    rows.map(async (row) => {
      if (row.id === null || row.status === "pending") {
        return;
      }
      try {
        await env.AGENT_EVENTS.getByName(row.agent_id).emit(
          changedEvent({ ...row, id: row.id }, activeReason, now)
        );
      } catch (error) {
        console.error("connection_event_emit_failed", error);
      }
    })
  );
}

function changedEvent(
  row: MovedConnection & { id: string },
  activeReason: "approved" | "extended",
  now: number
): PendingEvent {
  const reason =
    row.status === "active" ? activeReason : (row.ended_reason ?? "revoked");
  return {
    eventKey: `connection.changed:${row.id}:${row.status}:${reason}`,
    type: "connection.changed",
    connectionId: row.id,
    deviceId: row.device_id,
    occurredAt: now,
    data: {
      connectionId: row.id,
      deviceId: row.device_id,
      status: row.status,
      reason,
    },
  };
}

export async function expireConnections(env: Env): Promise<void> {
  const now = new Date();
  const [requests, accesses] = await database(env).batch([
    moveConnection(env, { move: "expire_request" }, undefined, now),
    moveConnection(env, { move: "expire_connection" }, undefined, now),
  ]);
  track(env, [
    ...endedMilestones(requests, () => false, "expired", "expiry_sweep"),
    ...endedMilestones(accesses, () => true, "expired", "expiry_sweep"),
  ]);
  await connectionsMoved(env, [...requests, ...accesses]);
}

/** Connections `which` matches that haven't ended, read in the batch that ends them. */
function liveConnections(env: Env, which: SQL | undefined) {
  return database(env)
    .select({ id: connections.id, status: connections.status })
    .from(connections)
    .where(and(which, inArray(connections.status, ["pending", "active"])));
}

interface Row {
  id: string | null;
}
/** One `connection_ended` per row a move just ended. */
function endedMilestones(
  rows: Row[],
  wasActive: (id: string) => boolean | undefined,
  reason: EndedReason,
  source: EndedSource
): Milestone[] {
  return rows.flatMap(({ id }) => {
    const active = id === null ? undefined : wasActive(id);
    return id === null || active === undefined
      ? []
      : [
          {
            purpose: "connection" as const,
            id,
            data: {
              event: "connection_ended" as const,
              reason,
              was_active: active,
              source,
            },
          },
        ];
  });
}
function statusBefore(rows: { id: string | null; status: string }[]) {
  const status = new Map(rows.map((row) => [row.id, row.status]));
  return (id: string) =>
    status.has(id) ? status.get(id) === "active" : undefined;
}

export async function endConnection(
  env: Env,
  which: SQL | undefined,
  reason: "revoked" | "computer_removed",
  options: {
    source: EndedSource;
    alongside?: BatchItem<"sqlite">;
    removedDeviceId?: string;
    retrySessions?: boolean;
    skipAgentEvents?: boolean;
  }
): Promise<number> {
  const before = liveConnections(env, which);
  const update = moveConnection(env, { move: "end_connection", reason }, which);
  const [live, ended] = await (options.alongside
    ? database(env).batch([before, update, options.alongside])
    : database(env).batch([before, update]));
  track(
    env,
    endedMilestones(ended, statusBefore(live), reason, options.source)
  );
  if (options.removedDeviceId) {
    const broker = env.DEVICES.getByName(options.removedDeviceId);
    await broker.revokeDevice();
    await broker.clearCalls(options.removedDeviceId);
  } else if (ended.length > 0 || options.retrySessions) {
    await revokeEndedSessions(env, which);
  }
  if (!options.skipAgentEvents) {
    await connectionsMoved(env, ended);
  }
  return ended.length;
}

/**
 * Ends every connection on a computer, including expired ones an extension
 * could still restore, if `owner` holds. Null when it doesn't.
 */
export async function endDeviceConnections(
  env: Env,
  deviceId: string,
  owner: SQL,
  source: EndedSource
): Promise<number | null> {
  const db = database(env);
  const which = and(
    eq(connections.device_id, deviceId),
    owner,
    or(
      inArray(connections.status, ["pending", "active"]),
      extendableConnection()
    )
  );
  const [owned, live, ended] = await db.batch([
    db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.id, deviceId), owner)),
    liveConnections(env, which),
    moveConnection(env, { move: "end_connection", reason: "revoked" }, which),
  ]);
  if (owned.length === 0) {
    return null;
  }
  track(env, endedMilestones(ended, statusBefore(live), "revoked", source));
  // Device-wide and unconditional, so retrying after an interrupted revoke still drops old sessions.
  await env.DEVICES.getByName(deviceId).revokeSessions();
  await connectionsMoved(env, ended);
  return ended.length;
}

async function revokeEndedSessions(env: Env, which: SQL | undefined) {
  const ended = await database(env)
    .select({ id: connections.id, device_id: connections.device_id })
    .from(connections)
    .where(and(which, eq(connections.status, "ended")))
    .all();
  for (const row of ended) {
    if (row.id && row.device_id) {
      await env.DEVICES.getByName(row.device_id).revokeSessions(row.id);
    }
  }
}

export async function stopSetupConnection(env: Env, id: string) {
  const which = eq(connections.id, id);
  const [live, declined, revoked] = await database(env).batch([
    liveConnections(env, which),
    moveConnection(
      env,
      { move: "decline_request", reason: "cancelled" },
      which
    ),
    moveConnection(env, { move: "end_connection", reason: "revoked" }, which),
  ]);
  const wasActive = statusBefore(live);
  track(env, [
    ...endedMilestones(declined, wasActive, "cancelled", "setup_page"),
    ...endedMilestones(revoked, wasActive, "revoked", "setup_page"),
  ]);
  if (declined.length === 0) {
    await revokeEndedSessions(env, which);
  }
  await connectionsMoved(env, [...declined, ...revoked]);
}

/** Ends a pending request the person refused in the helper's prompt. */
export async function denyRequest(env: Env, which: SQL): Promise<number> {
  const denied = await moveConnection(
    env,
    { move: "decline_request", reason: "denied" },
    which
  ).all();
  track(
    env,
    endedMilestones(denied, () => false, "denied", "helper_prompt")
  );
  await connectionsMoved(env, denied);
  return denied.length;
}

export async function extendConnection(
  env: Env,
  which: SQL | undefined,
  deviceId: string,
  id: string
) {
  const extended = await moveConnection(
    env,
    { move: "extend_connection" },
    which
  ).all();
  if (extended.length > 0) {
    await notifyExtensionDecision(env, deviceId, id);
    await connectionsMoved(env, extended, "extended");
  }
  return extended.length;
}

export async function notifyExtensionDecision(
  env: Env,
  deviceId: string,
  id: string
) {
  await env.DEVICES.getByName(deviceId).connectionExtended(deviceId, id);
}
