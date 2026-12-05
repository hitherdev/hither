import { and, eq, getTableColumns, sql, lte } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import type { Permissions } from "../../shared/permissions";
import { agentKindLabel, clientLabel } from "../../shared/product-events";
import { actorFor } from "../agents/access";
import type { Actor } from "../agents/access";
import { limitCreation } from "../agents/identity";
import {
  admitConnectionFor,
  cleanupIdentities,
  liveIdentityFor,
} from "../agents/lifecycle";
import { pseudonym, track } from "../analytics/analytics";
import { database } from "../db/client";
import { toConnectionWire } from "../db/contracts";
import {
  agents,
  connections,
  devices,
  connectionRequestLimits,
} from "../db/schema";
import { epochMs } from "../db/wire";
import { bearer, body, hash, json, randomToken } from "../http";
import { setupCommands } from "../setup-commands";
import { savePermissions } from "./permissions";
import { setupEmailAccount, setupEmailOffer } from "./setup-email";
import {
  stopSetupConnection,
  expireConnections,
  connectionAtTime,
  connectionDeadline,
} from "./state";
import { maxTemporarySeconds, setupExpiryMs } from "./timings";

export const connectInput = z
  .object({
    temporary: z.boolean().optional(),
    durationSeconds: z
      .number()
      .int()
      .min(60)
      .max(maxTemporarySeconds)
      .optional(),
    permissions: z
      .array(z.enum(["read", "write", "terminal", "browser", "desktop", "mcp"]))
      .min(1)
      .max(6)
      .describe(
        "Desktop and mcp (local MCP servers) each ask separately on the computer; temporary access drops them."
      )
      .default(["read", "write", "terminal", "browser"]),
  })
  .strict();
type StoredConnection = typeof connections.$inferSelect;
export type ConnectionRow = Omit<StoredConnection, "id"> & {
  id: string;
  agent_name: string;
  account_id: string | null;
  device_name: string | null;
};
function connectionSelect(env: Env) {
  return database(env)
    .select({
      ...getTableColumns(connections),
      agent_name: agents.name,
      account_id: agents.account_id,
      device_name: devices.name,
    })
    .from(connections)
    .innerJoin(agents, eq(agents.id, connections.agent_id))
    .leftJoin(devices, eq(devices.id, connections.device_id));
}

/** Desktop and MCP servers only go to lasting connections. */
function requestedPermissions(
  choices: z.infer<typeof connectInput>["permissions"],
  lasting: boolean
): Permissions {
  return {
    read: choices.includes("read") ? "all" : "off",
    write: choices.includes("write") ? "all" : "off",
    terminal: choices.includes("terminal") ? "sandboxed" : "off",
    browser: choices.includes("browser"),
    mcp: lasting && choices.includes("mcp"),
    desktop: lasting && choices.includes("desktop"),
  };
}

export async function requestComputer(
  env: Env,
  actor: Actor,
  origin: string,
  input: unknown
) {
  const parsed = connectInput.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_connection_request", 400);
  }
  const identity = await database(env)
    .select({
      agent_id: agents.id,
      kind: agents.kind,
      client: agents.client_name,
      expires_at: agents.expires_at,
    })
    .from(agents)
    .where(and(eq(agents.id, actor.agentId), liveIdentityFor(env)))
    .get();
  if (!identity?.agent_id) {
    throw new ApiError("unauthorized", 401);
  }
  const now = Date.now();
  const accessExpiry = connectionExpiry(identity, parsed.data, now);
  await limitCreation(
    env,
    "connect",
    identity.agent_id,
    identity.kind === "account" ? 10 : 25,
    500
  );
  const expiresAt = Math.min(now + setupExpiryMs, accessExpiry ?? Infinity);
  const human = randomToken();
  const code = await humanCode(human);
  const id = crypto.randomUUID();
  const requested = requestedPermissions(
    parsed.data.permissions,
    accessExpiry === null
  );
  const db = database(env);
  const insert = db.insert(connections).select(
    db
      .select({
        id: sql`${id}`.as("id"),
        agent_id: agents.id,
        status: sql`'pending'`.as("status"),
        created_at: sql`${now}`.as("created_at"),
        setup_expires_at: sql`${expiresAt}`.as("setup_expires_at"),
        access_expires_at: sql`${accessExpiry}`.as("access_expires_at"),
        setup_key_hash: sql`${await hash(human)}`.as("setup_key_hash"),
        pairing_code_hash: sql`${await hash(code)}`.as("pairing_code_hash"),
        requested_permissions: sql`${JSON.stringify(requested)}`.as(
          "requested_permissions"
        ),
        permissions: sql`${JSON.stringify(requested)}`.as("permissions"),
      })
      .from(agents)
      .where(and(eq(agents.id, identity.agent_id), admitConnectionFor(env)))
  );
  const [inserted, [account]] = await db.batch([
    insert,
    setupEmailAccount(env, actor),
  ]);
  if (inserted.meta.changes === 0) {
    throw new ApiError("connection_limit_or_identity_expired", 429);
  }
  const choices = new Set(parsed.data.permissions);
  track(env, [
    {
      purpose: "connection",
      id,
      data: {
        event: "connection_requested",
        agent_kind: agentKindLabel(identity.kind),
        client: clientLabel(identity.client),
        temporary: accessExpiry !== null,
        req_read: choices.has("read"),
        req_write: choices.has("write"),
        req_terminal: choices.has("terminal"),
        req_browser: choices.has("browser"),
        req_desktop: choices.has("desktop"),
        req_mcp: choices.has("mcp"),
      },
    },
  ]);
  return {
    ...setupEmailOffer(account),
    connectionId: id,
    setupUrl: `${origin}/setup#key=${human}`,
    expiresAt,
  };
}
function connectionExpiry(
  identity: { kind: string; expires_at: Date | null },
  input: z.infer<typeof connectInput>,
  now: number
): number | null {
  const temporary = identity.kind !== "account" || input.temporary === true;
  validateDuration(temporary, input.durationSeconds);
  return temporary
    ? Math.min(
        now + (input.durationSeconds ?? maxTemporarySeconds) * 1000,
        epochMs(identity.expires_at) ?? Infinity
      )
    : null;
}
function validateDuration(
  temporary: boolean,
  duration: number | undefined
): void {
  if (!temporary && duration !== undefined) {
    throw new ApiError("duration_requires_temporary", 400);
  }
}
export async function createConnection(
  request: Request,
  env: Env
): Promise<Response> {
  const actor = await actorFor(request, env);
  return json(
    await requestComputer(
      env,
      actor,
      new URL(request.url).origin,
      await body(request)
    ),
    201
  );
}
async function humanCode(key: string): Promise<string> {
  return (await hash(`pair:${key}`)).slice(0, 12).toUpperCase();
}

async function connectionByKey(
  request: Request,
  env: Env
): Promise<ConnectionRow> {
  const key = bearer(request);
  if (!key) {
    throw new ApiError("unauthorized", 401);
  }
  const row = await connectionSelect(env)
    .where(eq(connections.setup_key_hash, await hash(key)))
    .get();
  if (!row?.id) {
    throw new ApiError("unauthorized", 401);
  }
  return { ...row, id: row.id };
}
async function describeConnection(env: Env, row: ConnectionRow) {
  const { status, ended_reason: endedReason } = connectionAtTime(row);
  const readiness =
    status === "active" && row.device_id !== null
      ? await env.DEVICES.getByName(row.device_id).readiness()
      : "offline";
  const online = readiness !== "offline";
  return toConnectionWire({
    connectionId: row.id,
    status,
    endedReason,
    deviceId: row.device_id,
    deviceName: row.device_name,
    updateRequired: readiness === "update_required",
    online,
    expiresAt: connectionDeadline(row),
    temporary: row.access_expires_at !== null,
    setupStep: row.pairing_inspected_at
      ? ("awaiting_local_approval" as const)
      : ("run_setup" as const),
  });
}
export async function connectionStatus(
  request: Request,
  env: Env,
  id: string
): Promise<Response> {
  const actor = await actorFor(request, env);
  return json(await statusForAgent(env, actor, id));
}
export async function statusForAgent(env: Env, actor: Actor, id: unknown) {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) {
    throw new ApiError("invalid_connection_id", 400);
  }
  const row = await connectionSelect(env)
    .where(
      and(
        eq(connections.id, parsed.data),
        eq(connections.agent_id, actor.agentId)
      )
    )
    .get();
  if (!row?.id) {
    throw new ApiError("connection_not_found", 404);
  }
  return await describeConnection(env, { ...row, id: row.id });
}
export async function connectionView(
  request: Request,
  env: Env
): Promise<Response> {
  const row = await connectionByKey(request, env);
  const described = await describeConnection(env, row);
  const state = viewState(described);
  const view = {
    ...described,
    requestId: row.id,
    analyticsId: await pseudonym(env, "connection", row.id),
    agentName: row.agent_name,
    agentIdentityVerified: false,
    state,
    accessExpiresAt: epochMs(row.access_expires_at),
    permissions: row.permissions,
    requestedPermissions: row.requested_permissions,
  };
  if (described.status !== "pending") {
    return json(view);
  }
  const code = await humanCode(bearer(request));
  return json({
    ...view,
    code,
    ...setupCommands(new URL(request.url).origin, code),
  });
}
function viewState(view: Awaited<ReturnType<typeof describeConnection>>) {
  if (view.status === "ended") {
    return view.endedReason === "expired"
      ? ("expired" as const)
      : ("revoked" as const);
  }
  if (view.status === "pending") {
    return "waiting_for_approval" as const;
  }
  return view.online ? ("connected" as const) : ("offline" as const);
}
export async function guestPermissions(
  request: Request,
  env: Env
): Promise<Response> {
  const row = await connectionByKey(request, env);
  return json({
    permissions: await savePermissions(env, row.id, await body(request)),
  });
}
export async function cancelConnection(
  request: Request,
  env: Env
): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new ApiError("invalid_origin", 403);
  }
  const row = await connectionByKey(request, env);
  await stopSetupConnection(env, row.id);
  return json({ status: "ended" });
}
export async function cleanupConnectionLimits(env: Env): Promise<void> {
  await expireConnections(env);
  await cleanupIdentities(env);
  await database(env)
    .delete(connectionRequestLimits)
    .where(lte(connectionRequestLimits.expires_at, new Date()));
}
