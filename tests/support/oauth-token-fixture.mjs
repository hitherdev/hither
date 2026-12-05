import { createHash, randomUUID } from "node:crypto";

// Job and transfer isolation tests seed the provider's storage boundary. Full
// browser/code/refresh flows are exercised by oauth-provider-test.mjs.
export function oauthTokenFixture(
  db,
  agentId,
  clientId = randomUUID(),
  origin = "https://fixture.test"
) {
  const userId = `subject-${agentId}`;
  db.prepare(
    "INSERT OR IGNORE INTO auth_user(id,name,email,isGuest,createdAt,updatedAt) VALUES(?,?,?,1,?,?)"
  ).run(
    userId,
    "Synthetic",
    `${userId}@example.invalid`,
    Date.now(),
    Date.now()
  );
  db.prepare(
    "INSERT OR IGNORE INTO oauthClient(id,clientId,name,redirectUris,scopes,tokenEndpointAuthMethod,grantTypes) VALUES(?,?,?,?,?,?,?)"
  ).run(
    clientId,
    clientId,
    "Synthetic",
    JSON.stringify(["http://127.0.0.1/callback"]),
    JSON.stringify(["mcp", "offline_access"]),
    "none",
    JSON.stringify(["authorization_code", "refresh_token"])
  );
  db.prepare(
    "INSERT OR IGNORE INTO oauth_agents(user_id,client_id,agent_id) VALUES(?,?,?)"
  ).run(userId, clientId, agentId);
  const token = `hither_at_${randomUUID()}`;
  const digest = createHash("sha256")
    .update(token.slice(10))
    .digest("base64url");
  const tokenId = randomUUID();
  db.prepare(
    "INSERT INTO oauthAccessToken(id,token,clientId,userId,resources,scopes,expiresAt,createdAt) VALUES(?,?,?,?,?,?,?,?)"
  ).run(
    tokenId,
    digest,
    clientId,
    userId,
    JSON.stringify([`${origin}/mcp`]),
    JSON.stringify(["mcp", "offline_access"]),
    Date.now() + 3_600_000,
    Date.now()
  );
  return { token, tokenId, agentId };
}
