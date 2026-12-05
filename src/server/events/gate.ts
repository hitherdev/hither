import { and, inArray, isNull } from "drizzle-orm";

import { connectionAtTime } from "../connections/state";
import { database } from "../db/client";
import { connections, devices } from "../db/schema";

interface GatedEvent {
  type: string;
  connection_id: string | null;
  device_id: string | null;
}

/**
 * What D1 says now about the computers and connections behind some events.
 * D1 owns both facts, so a lost connection.changed emit or a toggle flipped
 * after an event was queued still stops delivery.
 */
export interface EventGate {
  /** Connections that are active now. */
  live: Set<string>;
  /** Computers whose person allows webhooks. */
  notifying: Set<string>;
}

// D1 binds at most 100 parameters per statement.
const maxIds = 100;

function chunks(ids: string[]): string[][] {
  const all = [...new Set(ids)];
  const out: string[][] = [];
  for (let i = 0; i < all.length; i += maxIds) {
    out.push(all.slice(i, i + maxIds));
  }
  return out;
}

function gatedConnection(event: GatedEvent): string | null {
  return event.type === "connection.changed" ? null : event.connection_id;
}

/** One D1 batch for every connection and computer `events` mention. Throws if D1 can't answer. */
export async function readGate(
  env: Pick<Env, "DB">,
  events: GatedEvent[],
  options: { devices: boolean; now: number }
): Promise<EventGate> {
  const { now } = options;
  const connectionIds = events.map(gatedConnection).filter((id) => id !== null);
  const deviceIds = options.devices
    ? events.map((event) => event.device_id).filter((id) => id !== null)
    : [];
  const gate: EventGate = { live: new Set(), notifying: new Set() };
  const db = database(env);
  const connectionReads = chunks(connectionIds).map((ids) =>
    db
      .select({
        id: connections.id,
        status: connections.status,
        setup_expires_at: connections.setup_expires_at,
        access_expires_at: connections.access_expires_at,
        ended_reason: connections.ended_reason,
      })
      .from(connections)
      .where(inArray(connections.id, ids))
  );
  const deviceReads = chunks(deviceIds).map((ids) =>
    db
      .select({ id: devices.id, notify_agents: devices.notify_agents })
      .from(devices)
      .where(and(inArray(devices.id, ids), isNull(devices.removed_at)))
  );
  const reads = [...connectionReads, ...deviceReads];
  const [first, ...rest] = reads;
  if (!first) {
    return gate;
  }
  const results = await db.batch([first, ...rest]);
  for (const row of results.flat()) {
    if ("status" in row) {
      if (row.id && connectionAtTime(row, now).status === "active") {
        gate.live.add(row.id);
      }
    } else if (row.id && row.notify_agents) {
      gate.notifying.add(row.id);
    }
  }
  return gate;
}

/** Job and transfer events stay hidden while their connection isn't active. */
export function blockedForPoll(event: GatedEvent, gate: EventGate): boolean {
  const connectionId = gatedConnection(event);
  return connectionId !== null && !gate.live.has(connectionId);
}

/** Webhooks also stop for a computer whose person turned Notify agents off. */
export function blockedForWebhook(event: GatedEvent, gate: EventGate): boolean {
  if (blockedForPoll(event, gate)) {
    return true;
  }
  return event.device_id !== null && !gate.notifying.has(event.device_id);
}
