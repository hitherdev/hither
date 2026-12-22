import { and, eq, isNull, lt, or, sql } from "drizzle-orm";

import { database } from "../db/client";
import { agents } from "../db/schema";
import type { Actor } from "./access";
import { agentLabel } from "./identity";

/** The dashboard shows minutes, so last-seen needs no finer refresh. */
const lastSeenWindowMs = 60_000;

interface Identity {
  /** Null keeps the stored name. */
  name: string | null;
  /** Undefined keeps the stored version. */
  version: string | null | undefined;
}

/**
 * Records the MCP client's name, version and last-seen time. Skips D1 when
 * the identity read with the token shows nothing changed within the window;
 * otherwise writes only if the row still differs, so concurrent requests
 * don't each rewrite it.
 */
export async function syncMcpAgent(
  env: Env,
  actor: Actor,
  client?: { name: string; version: string },
  now = Date.now()
): Promise<void> {
  const name = client ? agentLabel(client.name) : null;
  const identity: Identity = {
    name,
    version: name && client ? agentLabel(client.version) : undefined,
  };
  if (current(actor, identity, now)) {
    return;
  }
  await database(env)
    .update(agents)
    .set({
      last_seen_at: new Date(now),
      ...(identity.version === undefined
        ? {}
        : { client_version: identity.version }),
      client_name: sql`COALESCE(${name},${agents.client_name})`,
    })
    .where(and(eq(agents.id, actor.agentId), differs(identity, now)));
}

/** True when the identity read with the token already says all of this. */
function current(actor: Actor, identity: Identity, now: number): boolean {
  const { stored } = actor;
  if (!stored?.lastSeenAt || stored.lastSeenAt <= now - lastSeenWindowMs) {
    return false;
  }
  return (
    (identity.name === null || stored.clientName === identity.name) &&
    (identity.version === undefined ||
      stored.clientVersion === identity.version)
  );
}

/** The same test in SQL, guarding the write against concurrent requests. */
function differs(identity: Identity, now: number) {
  return or(
    isNull(agents.last_seen_at),
    lt(agents.last_seen_at, new Date(now - lastSeenWindowMs)),
    identity.name === null
      ? undefined
      : sql`${agents.client_name} IS NOT ${identity.name}`,
    identity.version === undefined
      ? undefined
      : sql`${agents.client_version} IS NOT ${identity.version}`
  );
}
