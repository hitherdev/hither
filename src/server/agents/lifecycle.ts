import {
  and,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";

import { anonymousIdleMs, dayMs } from "../connections/timings";
import { database } from "../db/client";
import { agents, connections, authUser, oauthAgents } from "../db/schema";

/** Admission, credential checks and cleanup all use the database clock. */
const clock = sql`unixepoch('subsec')*1000`;
const deadline = sql`CASE WHEN ${connections.status}='pending' THEN ${connections.setup_expires_at} ELSE ${connections.access_expires_at} END`;
const liveConnection = and(
  eq(connections.agent_id, agents.id),
  inArray(connections.status, ["pending", "active"]),
  or(isNull(deadline), gt(deadline, clock))
);

export function liveIdentityFor(env: Env) {
  const db = database(env);
  const live = db
    .select({ id: connections.id })
    .from(connections)
    .where(liveConnection);
  const lastEnd = db
    .select({
      ended: sql`MAX(CASE WHEN ${connections.status}='ended' THEN MIN(${connections.ended_at},COALESCE(${connections.access_expires_at},${connections.ended_at})) ELSE ${deadline} END)`,
    })
    .from(connections)
    .where(eq(connections.agent_id, agents.id));
  return and(
    isNull(agents.revoked_at),
    or(isNull(agents.expires_at), gt(agents.expires_at, clock)),
    or(
      ne(agents.kind, "anonymous_oauth"),
      exists(live),
      sql`COALESCE(${agents.idle_since},(${lastEnd}),${agents.created_at})>${clock}-${anonymousIdleMs}`
    )
  );
}

export const maxAnonymousLiveConnections = 5;

/** A live identity that may open one more connection: 5 live and 20 per UTC day, unless it's an account agent. */
export function admitConnectionFor(env: Env) {
  const live = database(env)
    .select({ count: count() })
    .from(connections)
    .where(liveConnection);
  return and(
    liveIdentityFor(env),
    or(
      eq(agents.kind, "account"),
      and(
        sql`(${live})<${maxAnonymousLiveConnections}`,
        or(
          isNull(agents.connection_day),
          ne(agents.connection_day, sql`CAST(${clock}/${dayMs} AS INTEGER)`),
          lt(agents.connections_today, 20)
        )
      )
    )
  );
}

export async function cleanupIdentities(env: Env): Promise<void> {
  const db = database(env);
  const deadGuest = db
    .select({ id: agents.id })
    .from(oauthAgents)
    .innerJoin(agents, eq(agents.id, oauthAgents.agentId))
    .where(
      and(
        eq(oauthAgents.userId, authUser.id),
        ne(agents.kind, "account"),
        not(liveIdentityFor(env))
      )
    );
  await db
    .delete(authUser)
    .where(and(eq(authUser.isGuest, true), exists(deadGuest)));

  await database(env)
    .delete(agents)
    .where(and(ne(agents.kind, "account"), not(liveIdentityFor(env))));
}
