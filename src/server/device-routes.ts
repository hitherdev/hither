import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { folderRulesSchema, permissionsSchema } from "../shared/permissions";
import {
  helperProtocolVersion,
  sessionPoliciesSchema,
} from "../shared/protocol";
import { sharingSchema } from "../shared/sharing";
import { policyFor } from "./agents/policy";
import { deviceFor, deviceForConnection, refreshConnectedDevice } from "./auth";
import {
  changeActivePermissions,
  currentFolders,
} from "./connections/permissions";
import { applySharing } from "./connections/sharing";
import { endConnection } from "./connections/state";
import { database } from "./db/client";
import {
  agents,
  authUser,
  connections,
  deviceAccounts,
  devices,
} from "./db/schema";
import { epochMs } from "./db/wire";
import { body, failure, hash, json, randomToken } from "./http";

export async function connectDevice(
  request: Request,
  env: Env
): Promise<Response> {
  const protocol = helperProtocol(request.headers.get("X-Hither-Protocol"));
  const device = await deviceForConnection(request, env, protocol);
  if (!device) {
    return failure("unauthorized", 401);
  }
  if (device.refresh) {
    await refreshConnectedDevice(env, device.id, protocol);
  }
  const forwarded = new Request(request);
  forwarded.headers.set("X-Hither-Device", device.id);
  forwarded.headers.set("X-Hither-Protocol", String(protocol));
  forwarded.headers.set(
    "X-Hither-Extensions-Pending",
    String(device.hasExtensions)
  );
  return await env.DEVICES.getByName(device.id).fetch(forwarded);
}

/** Agents with active access to this computer, for the helper's tray menu. */
export async function deviceConnections(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  const db = database(env);
  const owner = db
    .select({
      account: deviceAccounts.account_id,
      email: authUser.email,
      revision: deviceAccounts.trust_revision,
      sharing: deviceAccounts.shareable_permissions,
    })
    .from(deviceAccounts)
    .innerJoin(authUser, eq(authUser.id, deviceAccounts.account_id))
    .where(eq(deviceAccounts.device_id, device.id));
  const list = db
    .select({
      grantId: connections.id,
      permissions: connections.permissions,
      agentName: agents.name,
      expiresAt: connections.access_expires_at,
      mcpServers: connections.mcp_servers,
      remote: connections.trust_revision,
      folders: sql<string>`${currentFolders(connections.id)}`,
    })
    .from(connections)
    .innerJoin(agents, eq(agents.id, connections.agent_id))
    .where(
      and(
        eq(connections.device_id, device.id),
        eq(connections.status, "active"),
        or(
          isNull(connections.access_expires_at),
          gt(connections.access_expires_at, new Date())
        )
      )
    )
    .orderBy(desc(connections.created_at))
    .limit(50);
  const [[account], rows] = await db.batch([owner, list]);
  return json({
    connections: rows.map(({ remote, folders, ...row }) => ({
      ...row,
      folders: folderRulesSchema.parse(JSON.parse(folders)),
      expiresAt: epochMs(row.expiresAt),
      // The account that connected it remotely, within its sharing limit.
      grantedBy: remote === null ? null : (account?.email ?? null),
    })),
    notifyAgents: device.notifyAgents,
    account: account
      ? {
          id: account.account,
          email: account.email,
          revision: account.revision,
          sharing: account.sharing !== null,
        }
      : null,
  });
}

export async function sessionPolicies(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  const input = await body<{ authorities?: unknown }>(request);
  if (
    !Array.isArray(input.authorities) ||
    input.authorities.length > 64 ||
    !input.authorities.every((id) => typeof id === "string" && id.length <= 100)
  ) {
    return failure("invalid_authorities", 400);
  }
  const rows = await database(env)
    .select({
      id: sql<string>`${connections.id}`,
      expires_at: connections.access_expires_at,
    })
    .from(connections)
    .innerJoin(devices, eq(devices.id, connections.device_id))
    .where(
      and(
        eq(connections.device_id, device.id),
        isNull(devices.removed_at),
        eq(connections.status, "active"),
        or(
          isNull(connections.access_expires_at),
          gt(connections.access_expires_at, new Date())
        ),
        inArray(connections.id, input.authorities)
      )
    )
    .all();
  const policies = await Promise.all(
    rows.map(async (row) => ({
      ...(await policyFor(env, row.id)),
      expiresAt: epochMs(row.expires_at),
    }))
  );
  return json(
    sessionPoliciesSchema.parse({
      policies: policies.map((p) => ({
        authority: p.authority,
        expiresAt: p.expiresAt ?? null,
        permissions: p.permissions,
      })),
    })
  );
}

export async function revokeDeviceConnection(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  const input = z
    .object({ grantId: z.uuid() })
    .strict()
    .parse(await body(request));
  const changes = await endConnection(
    env,
    and(
      eq(connections.id, input.grantId),
      eq(connections.device_id, device.id)
    ),
    "revoked",
    { source: "tray" }
  );
  if (changes === 0) {
    return failure("connection_not_found", 404);
  }
  return json({ revoked: true });
}

export async function revokeDevice(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  await endConnection(
    env,
    eq(connections.device_id, device.id),
    "computer_removed",
    {
      source: "device_removed",
      removedDeviceId: device.id,
      alongside: database(env)
        .update(devices)
        .set({ removed_at: new Date(), token_hash: await hash(randomToken()) })
        .where(eq(devices.id, device.id)),
    }
  );
  return json({ revoked: true });
}

/** Version 6 adds computer-owned connection extension decisions. */
function helperProtocol(header: string | null): number {
  const version = Number(header);
  return Number.isInteger(version) && version >= 1
    ? Math.min(version, helperProtocolVersion)
    : 1;
}

export async function changeDevicePermissions(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  const input = z
    .strictObject({
      grantId: z.uuid(),
      permissions: permissionsSchema,
      expectedPermissions: permissionsSchema,
    })
    .parse(await body(request));
  const connection = await database(env)
    .select({
      id: connections.id,
      device_id: connections.device_id,
      access_expires_at: connections.access_expires_at,
    })
    .from(connections)
    .where(
      and(
        eq(connections.id, input.grantId),
        eq(connections.device_id, device.id)
      )
    )
    .get();
  if (!connection?.device_id || !connection.id) {
    return failure("connection_not_found", 404);
  }
  return json({
    permissions: await changeActivePermissions(
      env,
      { ...connection, id: connection.id, device_id: connection.device_id },
      input.permissions,
      { by: "machine" },
      undefined,
      input.expectedPermissions
    ),
  });
}

/** The helper mirrors a sharing limit the person just approved at the machine. */
export async function deviceSharing(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  await applySharing(env, device.id, sharingSchema.parse(await body(request)));
  return json({ saved: true });
}

/** Reads or updates per-computer settings synced between the helper and dashboard. */
export async function deviceSettingsRoute(
  request: Request,
  env: Env
): Promise<Response> {
  const device = await deviceFor(request, env);
  if (!device) {
    return failure("unauthorized", 401);
  }
  const input = z
    .strictObject({
      notifyAgents: z.boolean().optional(),
    })
    .parse(await body(request));
  if (input.notifyAgents !== undefined) {
    await database(env)
      .update(devices)
      .set({ notify_agents: input.notifyAgents })
      .where(and(eq(devices.id, device.id), isNull(devices.removed_at)))
      .run();
    return json({ notifyAgents: input.notifyAgents });
  }
  return json({ notifyAgents: device.notifyAgents });
}
