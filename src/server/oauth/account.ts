import { and, eq } from "drizzle-orm";

import { createAuth } from "../account-auth";
import { agentLabel } from "../agents/identity";
import { database } from "../db/client";
import { agents, oauthAgents } from "../db/schema";

export interface OAuthAccount {
  id: string;
  email: string;
}

export async function ensureOAuthAgent(
  env: Env,
  userId: string,
  clientId: string,
  name: string,
  guest: boolean
) {
  const db = database(env);
  const existing = await db
    .select()
    .from(oauthAgents)
    .where(
      and(eq(oauthAgents.userId, userId), eq(oauthAgents.clientId, clientId))
    )
    .get();
  if (existing) {
    await db
      .update(agents)
      .set({ revoked_at: null })
      .where(eq(agents.id, existing.agentId));
    return existing.agentId;
  }
  const id = crypto.randomUUID();
  const label = agentLabel(name) ?? "MCP client";
  await db.batch([
    db.insert(agents).values({
      id,
      kind: guest ? "anonymous_oauth" : "account",
      account_id: guest ? null : userId,
      name: label,
      client_name: label,
      source: "connection",
      created_at: new Date(),
      idle_since: guest ? new Date() : null,
    }),
    db.insert(oauthAgents).values({ userId, clientId, agentId: id }),
  ]);
  return id;
}

// Borrowed from Better Auth anonymous: unverified placeholder identity and an
// adapter-owned session. Linking retains this subject because issued tokens use it.
export async function createGuestSession(env: Env) {
  const context = await createAuth(env).$context;
  const user = await context.internalAdapter.createUser(
    {
      name: "Guest",
      email: `guest-${crypto.randomUUID()}@anonymous.invalid`,
      emailVerified: false,
      isGuest: true,
    },
    { method: "hither-guest" }
  );
  const session = await context.internalAdapter.createSession(user.id, false);
  return { user, session, context };
}
