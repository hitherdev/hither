import {
  and,
  eq,
  exists,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";

import { database } from "./db/client";
import { devices, connections } from "./db/schema";
import { bearer, hash } from "./http";

export interface Device {
  id: string;
  name: string;
  notifyAgents: boolean;
}

export async function deviceFor(
  request: Request,
  env: Env
): Promise<Device | null> {
  const token = bearer(request);
  if (!token) {
    return null;
  }
  return (
    (await database(env)
      .select({
        id: sql<string>`${devices.id}`,
        name: devices.name,
        notifyAgents: devices.notify_agents,
      })
      .from(devices)
      .where(await liveDeviceToken(token))
      .get()) ?? null
  );
}

export async function liveDeviceToken(token: string) {
  return and(
    eq(devices.token_hash, await hash(token)),
    isNull(devices.removed_at)
  );
}

function refreshDevice(protocol: number) {
  return or(
    ne(devices.protocol, protocol),
    isNull(devices.last_seen_at),
    lt(
      devices.last_seen_at,
      sql`CAST(unixepoch('subsec')*1000 AS INTEGER)-300000`
    )
  );
}

export interface ConnectingDevice extends Omit<Device, "notifyAgents"> {
  refresh: number;
  hasExtensions: number;
}

export async function deviceForConnection(
  request: Request,
  env: Env,
  protocol: number
): Promise<ConnectingDevice | null> {
  const token = bearer(request);
  if (!token) {
    return null;
  }
  const db = database(env);
  const extensions = db
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        eq(connections.device_id, devices.id),
        isNotNull(connections.extension_requested_at)
      )
    );
  return (
    (await db
      .select({
        id: sql<string>`${devices.id}`,
        name: devices.name,
        refresh: sql<number>`${refreshDevice(protocol)}`,
        hasExtensions: sql<number>`${exists(extensions)}`,
      })
      .from(devices)
      .where(await liveDeviceToken(token))
      .get()) ?? null
  );
}

export async function refreshConnectedDevice(
  env: Env,
  deviceId: string,
  protocol: number
): Promise<void> {
  await database(env)
    .update(devices)
    .set({
      last_seen_at: sql`CAST(unixepoch('subsec')*1000 AS INTEGER)`,
      protocol,
    })
    .where(
      and(
        eq(devices.id, deviceId),
        isNull(devices.removed_at),
        refreshDevice(protocol)
      )
    );
}
