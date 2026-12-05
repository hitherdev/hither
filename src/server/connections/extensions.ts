import { and, desc, eq, exists, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import type { ExtensionConnection } from "../../shared/extensions";
import { actorFor } from "../agents/access";
import type { Actor } from "../agents/access";
import { track } from "../analytics/analytics";
import { deviceFor } from "../auth";
import { database } from "../db/client";
import { toExtensionWire } from "../db/contracts";
import { agents, connections, authUser, devices } from "../db/schema";
import { epochMs } from "../db/wire";
import { body, json } from "../http";
import {
  extendConnection,
  extendableConnection,
  notifyExtensionDecision,
} from "./state";
import { extensionCooldownMs } from "./timings";

const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
function extensionParticipants(env: Env) {
  const db = database(env);
  const account = db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, connections.agent_id),
        eq(agents.kind, "account"),
        isNull(agents.revoked_at)
      )
    );
  const computer = db
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(eq(devices.id, connections.device_id), isNull(devices.removed_at))
    );
  return and(exists(account), exists(computer));
}
export const extensionInput = z.object({ connectionId: z.uuid() }).strict();

export async function requestExtension(env: Env, actor: Actor, input: unknown) {
  const { connectionId } = extensionInput.parse(input);
  const identity = await database(env)
    .select({ id: agents.id })
    .from(agents)
    .where(
      sql`${agents.id}=${actor.agentId} AND ${agents.kind}='account' AND ${agents.revoked_at} IS NULL`
    )
    .get();
  if (!identity) {
    throw new ApiError("account_agent_required", 403);
  }
  const owned = sql`${connections.id}=${connectionId} AND ${connections.agent_id}=${actor.agentId}`;
  const row = await database(env)
    .update(connections)
    .set({
      extension_requested_at: sql.raw(now),
      extension_requested_by_account: sql`(SELECT account_id FROM agents WHERE id=${connections.agent_id})`,
    })
    .where(
      and(
        owned,
        extendableConnection(),
        extensionParticipants(env),
        sql`${connections.extension_requested_at} IS NULL AND (${connections.extension_cooldown_started_at} IS NULL OR ${connections.extension_cooldown_started_at}<=${sql.raw(now)}-${extensionCooldownMs})`
      )
    )
    .returning({
      device_id: connections.device_id,
      extension_requested_at: connections.extension_requested_at,
    })
    .get();
  const current =
    row ??
    (await database(env)
      .select({ extension_requested_at: connections.extension_requested_at })
      .from(connections)
      .where(and(owned, extendableConnection(), extensionParticipants(env)))
      .get());
  if (!current) {
    throw new ApiError("extension_unavailable", 409);
  }
  if (current.extension_requested_at === null) {
    throw new ApiError("extension_rate_limited", 429);
  }
  if (row?.device_id) {
    await env.DEVICES.getByName(row.device_id).notifyExtensions(row.device_id);
  }
  return {
    connectionId,
    requestedAt: epochMs(current.extension_requested_at),
    status: "requested" as const,
  };
}
export async function requestExtensionRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(
    await requestExtension(
      env,
      await actorFor(request, env),
      await body(request)
    ),
    202
  );
}
export function extensionsQuery(env: Env, deviceId: string) {
  return database(env)
    .select({
      connectionId: sql<string>`${connections.id}`.as("connection_id"),
      agentName: agents.name,
      accountName:
        sql<string>`COALESCE(NULLIF(${authUser.email},''),${authUser.name})`.as(
          "account_name"
        ),
      expiresAt: connections.access_expires_at,
      requestedAt: connections.extension_requested_at,
    })
    .from(connections)
    .innerJoin(agents, eq(agents.id, connections.agent_id))
    .innerJoin(authUser, eq(authUser.id, agents.account_id))
    .where(
      and(
        eq(connections.device_id, deviceId),
        extendableConnection(),
        extensionParticipants(env)
      )
    )
    .orderBy(
      desc(connections.extension_requested_at),
      desc(connections.created_at)
    )
    .limit(100);
}
export function extensionRows(
  rows: Awaited<ReturnType<typeof extensionsQuery>>
): ExtensionConnection[] {
  return rows.map((row) => {
    if (!row.expiresAt) {
      throw new Error("extendable_connection_without_expiry");
    }
    return toExtensionWire({ ...row, expiresAt: row.expiresAt });
  });
}
export async function extensionsForDevice(env: Env, deviceId: string) {
  return extensionRows(await extensionsQuery(env, deviceId));
}

export async function listExtensions(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await requireDevice(request, env);
  return json({ connections: await extensionsForDevice(env, device.id) });
}
async function requireDevice(request: Request, env: Env) {
  const device = await deviceFor(request, env);
  if (!device) {
    throw new ApiError("unauthorized", 401);
  }
  return device;
}
const extensionDecision = extensionInput.extend({
  decision: z.enum(["allow", "deny"]),
  requestedAt: z.number().int().positive().optional(),
});
export async function decideExtension(
  env: Env,
  deviceId: string,
  input: unknown
) {
  const decision = extensionDecision.parse(input);
  if (decision.decision === "deny" && decision.requestedAt === undefined) {
    throw new ApiError("extension_request_required", 400);
  }
  const which = and(
    eq(connections.id, decision.connectionId),
    eq(connections.device_id, deviceId),
    extensionParticipants(env),
    decision.requestedAt === undefined
      ? undefined
      : sql`${connections.extension_requested_at}=${decision.requestedAt} AND ${connections.extension_requested_by_account}=(SELECT account_id FROM agents WHERE id=${connections.agent_id})`,
    sql`NOT EXISTS(SELECT 1 FROM connections other WHERE other.agent_id=${connections.agent_id} AND other.device_id=${connections.device_id} AND other.id!=${connections.id} AND other.status='active')`
  );
  const before = await database(env)
    .select({
      agent_id: connections.agent_id,
      status: connections.status,
      access_expires_at: connections.access_expires_at,
    })
    .from(connections)
    .where(eq(connections.id, decision.connectionId))
    .get();
  const changes =
    decision.decision === "allow"
      ? await extendConnection(env, which, deviceId, decision.connectionId)
      : await declineExtension(env, which, deviceId, decision.connectionId);
  if (changes === 0) {
    throw new ApiError("extension_unavailable", 409);
  }
  if (before) {
    track(env, [
      {
        purpose: "agent",
        id: before.agent_id,
        data: {
          event: "connection_extension_decided",
          decision: decision.decision,
          was_expired:
            before.status === "ended" ||
            (before.access_expires_at?.getTime() ?? Infinity) <= Date.now(),
        },
      },
    ]);
  }
  return {
    connectionId: decision.connectionId,
    extended: decision.decision === "allow",
  };
}
async function declineExtension(
  env: Env,
  which: SQL | undefined,
  deviceId: string,
  id: string
) {
  const result = await database(env)
    .update(connections)
    .set({
      extension_requested_at: null,
      extension_requested_by_account: null,
      extension_cooldown_started_at: sql.raw(now),
    })
    .where(and(which, extendableConnection()))
    .run();
  if (result.meta.changes > 0) {
    await notifyExtensionDecision(env, deviceId, id);
  }
  return result.meta.changes;
}

export async function decideExtensionRoute(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await requireDevice(request, env);
  return json(await decideExtension(env, device.id, await body(request)));
}
