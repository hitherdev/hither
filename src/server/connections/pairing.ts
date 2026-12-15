import { and, eq, exists, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { narrowPermissions, withinPermissions } from "../../shared/permissions";
import type { Permissions } from "../../shared/permissions";
import {
  agentKindLabel,
  clientLabel,
  platformLabel,
} from "../../shared/product-events";
import { sharingSchema } from "../../shared/sharing";
import type { Sharing } from "../../shared/sharing";
import { track } from "../analytics/analytics";
import type { Milestone } from "../analytics/analytics";
import { deviceFor } from "../auth";
import { database } from "../db/client";
import { toPairingWire } from "../db/contracts";
import { isUniqueViolation } from "../db/errors";
import {
  agents,
  authUser,
  connections,
  deviceAccounts,
  devices,
} from "../db/schema";
import { body, hash, json } from "../http";
import { describeAccess } from "./permissions";
import { applySharing } from "./sharing";
import { connectionsMoved, denyRequest, moveConnection } from "./state";

const codeInput = z.object({
  code: z.string().regex(/^[A-Fa-f0-9]{12}$/),
  platform: z.string().optional(),
});
async function pendingPairing(env: Env, code: string) {
  const row = await database(env)
    .select({
      id: connections.id,
      name: agents.name,
      agent_id: connections.agent_id,
      kind: agents.kind,
      client: agents.client_name,
      created_at: connections.created_at,
      access_expires_at: connections.access_expires_at,
      requested_permissions: connections.requested_permissions,
      permissions: connections.permissions,
      account_id: agents.account_id,
      account_email: authUser.email,
    })
    .from(connections)
    .innerJoin(agents, eq(agents.id, connections.agent_id))
    .leftJoin(authUser, eq(authUser.id, agents.account_id))
    .where(
      and(
        eq(connections.pairing_code_hash, await hash(code.toUpperCase())),
        eq(connections.status, "pending"),
        gt(connections.setup_expires_at, new Date()),
        isNull(agents.revoked_at),
        or(isNull(agents.expires_at), gt(agents.expires_at, new Date()))
      )
    )
    .get();
  if (!row?.id) {
    throw new ApiError("invalid_or_expired_code", 404);
  }
  return { ...row, id: row.id };
}
/** The answers to the separate local questions; omitted before they're asked. */
interface LocalAnswers {
  fullTerminal?: boolean;
  desktop?: boolean;
  mcp?: boolean;
}
function localPermissions(
  permissions: Permissions,
  temporary: boolean,
  platform: string | undefined,
  answers: LocalAnswers
): Permissions {
  return {
    ...permissions,
    terminal: localTerminal(
      permissions.terminal,
      temporary,
      platform,
      answers.fullTerminal
    ),
    desktop: locallyApproved(permissions.desktop, temporary, answers.desktop),
    mcp: locallyApproved(permissions.mcp, temporary, answers.mcp),
  };
}
/** Temporary Terminal stays sandboxed, and Windows has no sandbox. */
function localTerminal(
  terminal: Permissions["terminal"],
  temporary: boolean,
  platform: string | undefined,
  fullTerminal?: boolean
): Permissions["terminal"] {
  if (terminal === "off") {
    return "off";
  }
  if (temporary) {
    return platform === "win32" ? "off" : "sandboxed";
  }
  if (platform === "win32" && fullTerminal !== undefined) {
    return fullTerminal ? "full" : "off";
  }
  return fullTerminal === true ? "full" : terminal;
}
export async function inspectPairing(
  request: Request,
  env: Env
): Promise<Response> {
  const input = codeInput.parse(await body(request));
  const row = await pendingPairing(env, input.code);
  const db = database(env);
  // A paired computer identifies itself, so a duplicate is refused here
  // instead of after the person approves it.
  const device = await deviceFor(request, env);
  if (device && (await connected(env, row.agent_id, device.id))) {
    throw new ApiError("already_connected", 409);
  }
  const unchanged = and(
    eq(connections.id, row.id),
    eq(connections.status, "pending"),
    eq(connections.permissions, row.permissions)
  );
  const [first, updated] = await db.batch([
    db
      .update(connections)
      .set({ pairing_inspected_at: new Date() })
      .where(and(unchanged, isNull(connections.pairing_inspected_at)))
      .returning({ id: connections.id }),
    db
      .update(connections)
      .set({
        permissions: localPermissions(
          row.permissions,
          row.access_expires_at !== null,
          input.platform,
          {}
        ),
      })
      .where(unchanged),
  ]);
  if (updated.meta.changes !== 1) {
    throw new ApiError("connection_changed", 409);
  }
  if (first.length > 0) {
    track(env, [
      {
        purpose: "connection",
        id: row.id,
        data: {
          event: "pairing_inspected",
          platform: platformLabel(input.platform),
          agent_kind: agentKindLabel(row.kind),
          temporary: row.access_expires_at !== null,
        },
      },
    ]);
  }
  const current = await pendingPairing(env, input.code);
  const permissions = localPermissions(
    current.permissions,
    current.access_expires_at !== null,
    input.platform,
    {}
  );
  const account = sharingAccount(current);
  return json({
    ...toPairingWire({
      agentName: current.name,
      guestConnection: current.access_expires_at !== null,
      agentId: current.agent_id,
      accessExpiresAt: current.access_expires_at,
      requestedAccess: describeAccess(permissions),
      permissions,
    }),
    // The verified Hither account behind this agent, which the person may
    // also let connect other agents here. Never for a guest or an anonymous one.
    account: account && { id: account.id, email: account.email },
  });
}

async function connected(env: Env, agentId: string, deviceId: string) {
  const row = await database(env)
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        eq(connections.agent_id, agentId),
        eq(connections.device_id, deviceId),
        eq(connections.status, "active"),
        or(
          isNull(connections.access_expires_at),
          gt(connections.access_expires_at, new Date())
        )
      )
    )
    .get();
  return row !== undefined;
}

/** The account a pairing may share with: lasting, signed-in agents only. */
function sharingAccount(row: {
  kind: string;
  access_expires_at: Date | null;
  account_id: string | null;
  account_email: string | null;
}) {
  return row.kind === "account" &&
    row.access_expires_at === null &&
    row.account_id &&
    row.account_email
    ? { id: row.account_id, email: row.account_email }
    : null;
}

/**
 * Checks a sharing limit sent with a pairing before anything is approved:
 * only for the agent's own verified account, never a guest, and no wider than
 * the access approved in the same step.
 */
function checkPairingSharing(
  row: Parameters<typeof sharingAccount>[0],
  sharing: Sharing | undefined,
  permissions: Permissions
) {
  if (!sharing) {
    return;
  }
  const account = sharingAccount(row);
  if (!account || sharing.account !== account.id) {
    throw new ApiError("sharing_account_mismatch", 409);
  }
  if (
    sharing.permissions &&
    (!withinPermissions(permissions, sharing.permissions) ||
      (!permissions.mcp && sharing.mcpServers.length > 0))
  ) {
    throw new ApiError("exceeds_local_approval", 403);
  }
}

/**
 * Makes the pairing's account the machine's account and mirrors its limit.
 * A machine that already belongs to another account keeps it.
 */
async function attachSharing(env: Env, deviceId: string, sharing: Sharing) {
  const db = database(env);
  await db
    .insert(deviceAccounts)
    .values({ device_id: deviceId, account_id: sharing.account })
    .onConflictDoNothing()
    .run();
  await applySharing(env, deviceId, sharing);
}
/** The pending row as the helper saw it: still approvable, permissions unchanged. */
function unchangedRequest(
  env: Env,
  id: string,
  permissions: Permissions,
  now: Date
) {
  return and(
    eq(connections.id, id),
    eq(connections.permissions, permissions),
    approvalGuard(env, now)
  );
}
function approvalGuard(env: Env, now: Date) {
  const identity = database(env)
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, connections.agent_id),
        isNull(agents.revoked_at),
        or(isNull(agents.expires_at), gt(agents.expires_at, now)),
        or(isNotNull(connections.access_expires_at), eq(agents.kind, "account"))
      )
    );
  return and(
    eq(connections.status, "pending"),
    gt(connections.setup_expires_at, now),
    or(
      isNull(connections.access_expires_at),
      gt(connections.access_expires_at, now)
    ),
    exists(identity)
  );
}
function activate(
  env: Env,
  id: string,
  deviceId: string,
  permissions: Permissions,
  previousPermissions: Permissions,
  now = new Date()
) {
  const computer = database(env)
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.id, deviceId), isNull(devices.removed_at)));
  return moveConnection(
    env,
    { move: "approve_request", deviceId, permissions },
    and(unchangedRequest(env, id, previousPermissions, now), exists(computer)),
    now
  );
}
export async function registerDevice(
  request: Request,
  env: Env
): Promise<Response> {
  const input = codeInput
    .extend({
      name: z.string().min(1).max(100),
      deviceToken: z.string().min(40).max(200),
      fullTerminal: z.boolean().optional(),
      desktop: z.boolean().optional(),
      mcp: z.boolean().optional(),
      // What the person let this agent's account give other agents here.
      sharing: sharingSchema.optional(),
    })
    .strict()
    .parse(await body(request));
  const row = await pendingPairing(env, input.code);
  const deviceId = crypto.randomUUID();
  const tokenHash = await hash(input.deviceToken);
  const now = new Date();
  const permissions = localPermissions(
    row.permissions,
    row.access_expires_at !== null,
    input.platform,
    localAnswers(input)
  );
  checkPairingSharing(row, input.sharing, permissions);
  const results = await database(env).batch([
    database(env)
      .insert(devices)
      .select(
        database(env)
          .select({
            id: sql`${deviceId}`.as("id"),
            name: sql`${input.name}`.as("name"),
            token_hash: sql`${tokenHash}`.as("token_hash"),
          })
          .from(connections)
          .where(unchangedRequest(env, row.id, row.permissions, now))
      ),
    activate(env, row.id, deviceId, permissions, row.permissions, now),
  ]);
  if (results[1].length === 0) {
    throw new ApiError("connection_unavailable", 409);
  }
  track(env, [
    activationMilestone(row, permissions, input.platform, true, now),
  ]);
  await connectionsMoved(env, results[1]);
  if (input.sharing) {
    await attachSharing(env, deviceId, input.sharing);
  }
  return json(
    { deviceId, name: input.name, grantId: row.id, permissions },
    201
  );
}
export async function grantDevice(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    throw new ApiError("unauthorized", 401);
  }
  const input = codeInput
    .extend({
      fullTerminal: z.boolean().optional(),
      desktop: z.boolean().optional(),
      mcp: z.boolean().optional(),
      sharing: sharingSchema.optional(),
    })
    .strict()
    .parse(await body(request));
  const row = await pendingPairing(env, input.code);
  const now = new Date();
  const permissions = localPermissions(
    row.permissions,
    row.access_expires_at !== null,
    input.platform,
    localAnswers(input)
  );
  checkPairingSharing(row, input.sharing, permissions);
  if (input.sharing) {
    const owner = await database(env)
      .select({ account_id: deviceAccounts.account_id })
      .from(deviceAccounts)
      .where(eq(deviceAccounts.device_id, device.id))
      .get();
    if (owner && owner.account_id !== input.sharing.account) {
      throw new ApiError("device_belongs_to_another_account", 403);
    }
  }
  let replaced: Awaited<ReturnType<typeof moveConnection>>;
  let activated: Awaited<ReturnType<typeof moveConnection>>;
  try {
    [replaced, activated] = await database(env).batch([
      moveConnection(
        env,
        { move: "expire_connection", replacing: true },
        and(
          eq(connections.agent_id, row.agent_id),
          eq(connections.device_id, device.id)
        ),
        now
      ),
      activate(env, row.id, device.id, permissions, row.permissions, now),
    ]);
  } catch (error) {
    if (isUniqueViolation(error, "connections")) {
      throw new ApiError("already_connected", 409);
    }
    throw error;
  }
  if (activated.length === 0) {
    throw new ApiError("connection_unavailable", 409);
  }
  track(env, [
    ...replaced.flatMap(({ id }) =>
      id
        ? [
            {
              purpose: "connection" as const,
              id,
              data: {
                event: "connection_ended" as const,
                reason: "expired" as const,
                was_active: true,
                source: "replaced" as const,
              },
            },
          ]
        : []
    ),
    activationMilestone(row, permissions, input.platform, false, now),
  ]);
  await connectionsMoved(env, [...replaced, ...activated]);
  if (input.sharing) {
    await attachSharing(env, device.id, input.sharing);
  }
  return json(
    { deviceId: device.id, connected: true, grantId: row.id, permissions },
    201
  );
}
export async function denyPairing(
  request: Request,
  env: Env
): Promise<Response> {
  const input = codeInput
    .pick({ code: true })
    .strict()
    .parse(await body(request));
  const denied = await denyRequest(
    env,
    eq(connections.pairing_code_hash, await hash(input.code.toUpperCase()))
  );
  if (denied === 0) {
    throw new ApiError("invalid_or_expired_code", 404);
  }
  return json({ denied: true });
}

function activationMilestone(
  row: Awaited<ReturnType<typeof pendingPairing>>,
  permissions: Permissions,
  platform: string | undefined,
  isNewDevice: boolean,
  now: Date
): Milestone {
  const requested = row.requested_permissions;
  const capped = narrowPermissions(requested, permissions);
  return {
    purpose: "connection",
    id: row.id,
    data: {
      event: "connection_activated",
      is_new_device: isNewDevice,
      platform: platformLabel(platform),
      agent_kind: agentKindLabel(row.kind),
      client: clientLabel(row.client),
      temporary: row.access_expires_at !== null,
      terminal_mode: permissions.terminal,
      read_scope: permissions.read,
      write_scope: permissions.write,
      browser: permissions.browser,
      desktop: permissions.desktop,
      mcp: permissions.mcp,
      narrowed: Object.entries(capped).some(
        ([key, value]) => requested[key as keyof Permissions] !== value
      ),
      time_to_approve_sec: Math.round(
        (now.getTime() - row.created_at.getTime()) / 1000
      ),
    },
  };
}

/** A missing answer means No once the helper has asked its questions. */
function localAnswers(input: LocalAnswers): Required<LocalAnswers> {
  return {
    fullTerminal: input.fullTerminal === true,
    desktop: input.desktop === true,
    mcp: input.mcp === true,
  };
}
function locallyApproved(
  requested: boolean,
  temporary: boolean,
  answer?: boolean
): boolean {
  return !temporary && requested && (answer ?? requested);
}
