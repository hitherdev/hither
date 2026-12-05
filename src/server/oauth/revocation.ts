import { and, eq, exists } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { database } from "../db/client";
import {
  oauthAccessToken,
  oauthRefreshToken,
  oauthConsent,
  oauthAgents,
} from "../db/schema";

export async function revokeOAuthAgent(env: Env, agentId: string) {
  const db = database(env);
  const subject = (userId: AnySQLiteColumn, clientId: AnySQLiteColumn) =>
    exists(
      db
        .select({ id: oauthAgents.agentId })
        .from(oauthAgents)
        .where(
          and(
            eq(oauthAgents.agentId, agentId),
            eq(oauthAgents.userId, userId),
            eq(oauthAgents.clientId, clientId)
          )
        )
    );
  await db.batch([
    db
      .delete(oauthAccessToken)
      .where(subject(oauthAccessToken.userId, oauthAccessToken.clientId)),
    db
      .delete(oauthRefreshToken)
      .where(subject(oauthRefreshToken.userId, oauthRefreshToken.clientId)),
    db
      .delete(oauthConsent)
      .where(subject(oauthConsent.userId, oauthConsent.clientId)),
  ]);
}
