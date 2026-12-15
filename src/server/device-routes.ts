import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { permissionsSchema } from "../shared/permissions";
import {
  helperProtocolVersion,
  sessionPoliciesSchema,
} from "../shared/protocol";
import { effectivePermissions } from "./agents/policy";
import { deviceFor, deviceForConnection, refreshConnectedDevice } from "./auth";
import { changeActivePermissions } from "./connections/permissions";
import { endConnection } from "./connections/state";
import { database } from "./db/client";
import { connections, devices, agents, deviceAccounts } from "./db/schema";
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
  const rows = await database(env)
    .select({
      grantId: connections.id,
      permissions: connections.permissions,
      agentName: agents.name,
      expiresAt: connections.access_expires_at,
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
  return json({
    connections: rows.map((row) => ({
      ...row,
      expiresAt: epochMs(row.expiresAt),
    })),
    notifyAgents: device.notifyAgents,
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
      permissions: connections.permissions,
      device_permissions: deviceAccounts.permissions,
    })
    .from(connections)
    .innerJoin(devices, eq(devices.id, connections.device_id))
    .leftJoin(
      deviceAccounts,
      eq(deviceAccounts.device_id, connections.device_id)
    )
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
  return json(
    sessionPoliciesSchema.parse({
      policies: rows.map((row) => ({
        authority: row.id,
        expiresAt: epochMs(row.expires_at),
        permissions: effectivePermissions(row),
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
      undefined,
      input.expectedPermissions
    ),
  });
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
