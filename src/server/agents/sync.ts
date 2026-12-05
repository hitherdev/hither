import { eq, sql } from "drizzle-orm";

import { database } from "../db/client";
import { agents } from "../db/schema";
import type { Actor } from "./access";
import { agentLabel } from "./identity";

export async function syncMcpAgent(
  env: Env,
  actor: Actor,
  client?: { name: string; version: string }
): Promise<void> {
  const label = client ? agentLabel(client.name) : null;
  const db = database(env);
  await db
    .update(agents)
    .set({
      last_seen_at: new Date(),
      ...(label && client
        ? { client_version: agentLabel(client.version) }
        : {}),
      client_name: sql`COALESCE(${label},${agents.client_name})`,
    })
    .where(eq(agents.id, actor.agentId));
}
