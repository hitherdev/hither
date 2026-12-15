import { Buffer } from "node:buffer";

import {
  and,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  max,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { parseCallId } from "../../shared/handle";
import { validateOperation } from "../../shared/operations";
import { agentKindLabel, clientLabel } from "../../shared/product-events";
import type { CallTelemetry } from "../analytics/operations";
import { listCalls } from "../calls";
import { sendSetupEmail } from "../connections/setup-email";
import { database } from "../db/client";
import { toDeviceWire, toPolicyWire } from "../db/contracts";
import {
  agents,
  authSession,
  authUser,
  connections,
  devices as computers,
  oauthAccessToken,
  oauthAgents,
  oauthClient,
  oauthResource,
} from "../db/schema";
import { epochMs } from "../db/wire";
import { bearer, body, json } from "../http";
import { liveIdentityFor } from "./lifecycle";
import {
  activeConnection,
  activePolicy,
  loadPolicy,
  policyQuery,
  policyFromRows,
  requirePolicy,
  requireOperation,
} from "./policy";
import type { Actor } from "./policy";

export type { Actor } from "./policy";
export type { OperationReply as Reply } from "../../shared/protocol";
export async function actorFor(
  request: Request,
  env: Env,
  target?: { deviceId?: string }
): Promise<Actor> {
  const token = bearer(request);
  if (!token?.startsWith("hither_at_")) {
    throw new ApiError("unauthorized", 401);
  }
  const url = new URL(request.url);
  const resource = `${url.origin}${url.pathname.startsWith("/api/") ? "/mcp" : url.pathname}`;
  return await oauthActor(env, token, resource, target);
}

export async function listDevices(env: Env, actor: Actor) {
  const rows = await database(env)
    .select({
      id: computers.id,
      name: computers.name,
      last_seen_at: computers.last_seen_at,
      connectionId: sql`${connections.id}`
        .mapWith(connections.id)
        .as("connectionId"),
      access_expires_at: connections.access_expires_at,
    })
    .from(computers)
    .innerJoin(connections, eq(connections.device_id, computers.id))
    .where(activeConnection(actor))
    .limit(101);
  if (rows.length > 100) {
    throw new ApiError("device_list_limit", 409);
  }
  const devices = await Promise.all(
    rows.map(async (device) => {
      const readiness = await env.DEVICES.getByName(device.id!).readiness();
      return {
        ...toDeviceWire(device),
        access_expires_at: epochMs(device.access_expires_at),
        online: readiness !== "offline",
        updateRequired: readiness === "update_required",
      };
    })
  );
  return { devices };
}

export async function authorizeCall(
  env: Env,
  actor: Actor,
  call: {
    operation: string;
    args?: unknown;
  } & DeviceRoute
) {
  const { agentId } = actor;
  const operation = validateOperation(call.operation, call.args ?? {});
  const access = call.access ?? (await activePolicy(env, actor, call.deviceId));
  const { grant } = access;
  const policy = {
    ...access.policy,
    expiresAt: grant.expires_at,
    checkedAt: access.checkedAt,
  };
  requireOperation(policy, operation.operation);
  const telemetry: CallTelemetry = {
    grantId: grant.id,
    approvedAt: grant.approved_at,
    client: actor.client ?? "other",
    agentKind: agentKindLabel(actor.kind),
  };
  return {
    agentId,
    operation,
    policy: toPolicyWire(policy),
    grant,
    /** The connection as loaded, for work that outlives the call. */
    access,
    telemetry,
  };
}

export async function listOperations(env: Env, actor: Actor) {
  const { agentId } = actor;
  const rows = await database(env)
    .selectDistinct({ device_id: connections.device_id })
    .from(connections)
    .where(
      and(eq(connections.agent_id, agentId), isNotNull(connections.device_id))
    )
    .groupBy(connections.device_id)
    .orderBy(desc(max(connections.created_at)))
    .limit(100);
  return {
    operations: await listCalls(
      env,
      rows.filter(
        (row): row is { device_id: string } => row.device_id !== null
      ),
      agentId,
      100
    ),
  };
}

export async function listDevicesRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(await listDevices(env, await actorFor(request, env)));
}

export async function listOperationsRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(await listOperations(env, await actorFor(request, env)));
}

export async function emailSetupLinkRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(
    await sendSetupEmail(
      env,
      await actorFor(request, env),
      new URL(request.url).origin,
      await body(request)
    )
  );
}

export interface DeviceRoute {
  deviceId: string;
  access?: Awaited<ReturnType<typeof activePolicy>>;
}

export async function resolveDevice(
  env: Env,
  actor: Actor,
  deviceId?: string
): Promise<DeviceRoute> {
  const initial =
    actor.initialPolicy?.deviceId === deviceId
      ? actor.initialPolicy
      : undefined;
  if (deviceId) {
    return { deviceId, access: initial && requirePolicy(initial.access) };
  }
  const access = initial ? initial.access : await loadPolicy(env, actor);
  if (access === null) {
    throw new ApiError("no_computer", 409, { next: "devices action connect" });
  }
  if (access !== "ambiguous") {
    return { deviceId: access.deviceId, access };
  }
  const { devices } = await listDevices(env, actor);
  throw new ApiError("device_required", 400, {
    computers: devices.map(({ id, name, online }) => ({ id, name, online })),
  });
}

/** Operations whose handle argument starts with its computer's ID. */
const handleArguments = new Map<string, "sessionId" | "transferId">([
  ["shell.read", "sessionId"],
  ["shell.write", "sessionId"],
  ["shell.kill", "sessionId"],
  ["shell.status", "sessionId"],
  ["bulk.status", "transferId"],
  ["bulk.cancel", "transferId"],
]);

const routingHandles = z.object({
  sessionId: z.string().optional(),
  transferId: z.string().optional(),
});

function handleDevice(operation: string, args: unknown): string | undefined {
  const name = handleArguments.get(operation);
  if (!name) {
    return undefined;
  }
  const handle = routingHandles.safeParse(args);
  const value = handle.success ? handle.data[name] : undefined;
  return value ? parseCallId(value)?.deviceId : undefined;
}

/**
 * A session or transfer ID starts with its computer's ID, so a call with one
 * needs no deviceId. Routing still goes through resolveDevice and
 * authorizeCall, which check the agent may use that computer.
 */
export async function resolveCallDevice(
  env: Env,
  actor: Actor,
  call: { deviceId?: string; operation: string; args?: unknown }
): Promise<DeviceRoute> {
  const handleOwner = handleDevice(call.operation, call.args);
  if (handleOwner && call.deviceId && call.deviceId !== handleOwner) {
    const name = handleArguments.get(call.operation);
    throw new ApiError(
      name === "sessionId"
        ? "session_device_mismatch"
        : "transfer_device_mismatch",
      400,
      { next: `Omit deviceId; the ${name} names its computer.` }
    );
  }
  return await resolveDevice(env, actor, call.deviceId ?? handleOwner);
}

/**
 * Mirrors Better Auth's opaque-token validation in one primary read so tool
 * calls skip booting Better Auth. Issuing, refresh and revoke stay in Better
 * Auth. Like before, DPoP `cnf` bindings are not enforced on this path.
 */
async function oauthActor(
  env: Env,
  token: string,
  resource: string,
  target?: { deviceId?: string }
): Promise<Actor> {
  if (!env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
    throw new Error(
      "Sign-in is not configured. Set BETTER_AUTH_SECRET and BETTER_AUTH_URL."
    );
  }
  const { origin } = new URL(env.BETTER_AUTH_URL);
  const configured = `${origin}/mcp`;
  const userinfo = `${origin}/api/auth/oauth2/userinfo`;
  const clock = sql`unixepoch('subsec')*1000`;
  const db = database(env);
  const query = db
    .select({
      kind: agents.kind,
      agentId: agents.id,
      client: agents.client_name,
      clientVersion: agents.client_version,
      lastSeenAt: agents.last_seen_at,
    })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .innerJoin(authUser, eq(authUser.id, oauthAccessToken.userId))
    .innerJoin(
      oauthAgents,
      and(
        eq(oauthAgents.userId, oauthAccessToken.userId),
        eq(oauthAgents.clientId, oauthAccessToken.clientId)
      )
    )
    .innerJoin(agents, eq(agents.id, oauthAgents.agentId))
    .leftJoin(authSession, eq(authSession.id, oauthAccessToken.sessionId))
    .where(
      and(
        eq(oauthAccessToken.token, await tokenHash(token)),
        gte(oauthAccessToken.expiresAt, clock),
        isNull(oauthAccessToken.revoked),
        sql`coalesce(${oauthClient.disabled}, 0) = 0`,
        or(
          isNull(oauthAccessToken.sessionId),
          gte(authSession.expiresAt, clock)
        ),
        sql`json_type(${oauthAccessToken.scopes}) = 'array' and json_type(${oauthAccessToken.resources}) = 'array'`,
        sql`exists (select 1 from json_each(${oauthAccessToken.scopes}) where value = 'mcp')`,
        sql`exists (select 1 from json_each(${oauthAccessToken.resources}) where value = ${resource})`,
        sql`not exists (select 1 from json_each(${oauthAccessToken.resources}) where type != 'text' or (value != ${configured} and value != ${userinfo} and value not in (select ${oauthResource.identifier} from ${oauthResource})))`,
        liveIdentityFor(env)
      )
    )
    .limit(1);
  let identity;
  let initialPolicy: Actor["initialPolicy"];
  if (target) {
    // One primary statement per POST. A valid identity must survive a
    // missing grant so the caller sees a machine error instead of a 401.
    const authenticated = db.$with("authenticated").as(query);
    const agentId = db
      .select({ id: authenticated.agentId })
      .from(authenticated);
    const checkedAt = Date.now();
    const access = policyQuery(env, sql`(${agentId})`, target.deviceId).as(
      "access"
    );
    const rows = await db
      .with(authenticated)
      .select()
      .from(authenticated)
      .leftJoin(access, sql`true`)
      .orderBy(access.folder_id);
    identity = rows[0]?.authenticated;
    initialPolicy = {
      deviceId: target.deviceId,
      access: policyFromRows(
        rows.flatMap((row) => (row.access ? [row.access] : [])),
        checkedAt
      ),
    };
  } else {
    identity = await query.get();
  }
  if (!identity?.agentId) {
    throw new ApiError("unauthorized", 401);
  }
  return {
    initialPolicy,
    kind: identity.kind,
    agentId: identity.agentId,
    client: clientLabel(identity.client),
    stored: {
      clientName: identity.client,
      clientVersion: identity.clientVersion,
      lastSeenAt: identity.lastSeenAt?.getTime() ?? null,
    },
  };
}

/** Better Auth stores unpadded base64url SHA-256 of the unprefixed token. */
async function tokenHash(token: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token.slice("hither_at_".length))
  );
  return Buffer.from(digest).toString("base64url");
}
