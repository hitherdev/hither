import { and, eq, isNull } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import { endConnection } from "../connections/state";
import { database } from "../db/client";
import { agents, connections, oauthAgents, oauthConsent } from "../db/schema";
import { revokeOAuthAgent } from "../oauth/revocation";
import { consoleInputs } from "./contracts";

/**
 * Chosen on purpose in the dashboard: the app's next sign-in shows the Connect
 * screen and its machine picker again. Only the stored consent goes; tokens
 * and machine access stay as they are.
 */
export async function reconnectAgent(
  env: Env,
  accountId: string,
  input: unknown
) {
  const { agentId } = consoleInputs["reconnect-agent"].parse(input);
  const db = database(env);
  const subject = await db
    .select({ clientId: oauthAgents.clientId })
    .from(oauthAgents)
    .innerJoin(agents, eq(agents.id, oauthAgents.agentId))
    .where(
      and(
        eq(oauthAgents.agentId, agentId),
        eq(oauthAgents.userId, accountId),
        eq(agents.account_id, accountId),
        isNull(agents.revoked_at)
      )
    )
    .get();
  if (!subject) {
    throw new ApiError("agent_not_found", 404);
  }
  await db
    .delete(oauthConsent)
    .where(
      and(
        eq(oauthConsent.userId, accountId),
        eq(oauthConsent.clientId, subject.clientId)
      )
    )
    .run();
  return { reconnect: true };
}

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
