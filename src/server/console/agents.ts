import { and, eq } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import { endConnection } from "../connections/state";
import { database } from "../db/client";
import { agents, connections } from "../db/schema";
import { revokeOAuthAgent } from "../oauth/revocation";
import { consoleInputs } from "./contracts";

/** Ends the agent's OAuth access and every connection it holds. */
export async function revokeAgent(env: Env, accountId: string, input: unknown) {
  const { agentId } = consoleInputs["revoke-agent"].parse(input);
  const db = database(env);
  const agent = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.account_id, accountId)))
    .get();
  if (!agent) {
    throw new ApiError("agent_not_found", 404);
  }
  await revokeOAuthAgent(env, agentId);
  await endConnection(env, eq(connections.agent_id, agentId), "revoked", {
    source: "agent_revoked",
    retrySessions: true,
    skipAgentEvents: true,
    alongside: db
      .update(agents)
      .set({ revoked_at: new Date() })
      .where(eq(agents.id, agentId)),
  });
  await env.AGENT_EVENTS.getByName(agentId).terminateAll();
  return { revoked: true };
}
