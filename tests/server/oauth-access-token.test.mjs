import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { test } from "vite-plus/test";

import { Hither } from "../../dist/sdk/index.js";
import { oauthTokenFixture } from "../support/oauth-token-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("tool calls verify access tokens in one read and refuse every dead token", async () => {
  const { db, env, fetch } = await workerFixture();
  const agentId = randomUUID();
  db.prepare(
    "INSERT INTO agents(id,kind,name,created_at) VALUES(?,'anonymous_oauth','verifier',?)"
  ).run(agentId, Date.now());
  const { token, tokenId } = oauthTokenFixture(db, agentId);
  const sessionId = randomUUID();
  const { userId, clientId } = db
    .prepare("SELECT userId, clientId FROM oauthAccessToken WHERE id=?")
    .get(tokenId);
  db.prepare(
    "INSERT INTO auth_session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES(?,?,?,?,?,?)"
  ).run(sessionId, Date.now() + 3_600_000, randomUUID(), 0, 0, userId);
  db.prepare("UPDATE oauthAccessToken SET sessionId=? WHERE id=?").run(
    sessionId,
    tokenId
  );

  const statements = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => {
    statements.push(sql);
    return prepare(sql);
  };
  const outbound = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("token verification must not fetch");
  };
  const api = new Hither({ url: "https://fixture.test", fetch, token });
  try {
    assert.deepEqual(await api.devices(), []);
  } finally {
    globalThis.fetch = outbound;
  }
  const authReads = statements.filter((sql) =>
    /oauthAccessToken|oauthClient|auth_session|auth_user|oauthResource/.test(
      sql
    )
  );
  assert.equal(authReads.length, 1, "one read authorizes the call");

  const refused = async (change, restore, reason) => {
    db.exec(change);
    try {
      await assert.rejects(api.devices(), /unauthorized/, reason);
    } finally {
      db.exec(restore);
    }
  };
  const tokenEdit = (set, back) => [
    `UPDATE oauthAccessToken SET ${set} WHERE id='${tokenId}'`,
    `UPDATE oauthAccessToken SET ${back} WHERE id='${tokenId}'`,
  ];
  const expires = Date.now() + 3_600_000;
  for (const [change, restore, reason] of [
    [...tokenEdit("expiresAt=1", `expiresAt=${expires}`), "expired token"],
    [...tokenEdit("expiresAt=NULL", `expiresAt=${expires}`), "no expiry"],
    [...tokenEdit("revoked=1", "revoked=NULL"), "revoked token"],
    [
      ...tokenEdit(`scopes='["offline_access"]'`, `scopes='["mcp"]'`),
      "token without the mcp scope",
    ],
    [
      ...tokenEdit(
        `resources='["https://other.test/mcp"]'`,
        `resources='["https://fixture.test/mcp"]'`
      ),
      "token for another resource",
    ],
    [
      ...tokenEdit(
        `resources='["https://fixture.test/mcp","https://unknown.test/x"]'`,
        `resources='["https://fixture.test/mcp"]'`
      ),
      "token naming an unregistered resource",
    ],
    [
      ...tokenEdit(
        `resources='"https://fixture.test/mcp"'`,
        `resources='["https://fixture.test/mcp"]'`
      ),
      "resources stored as a bare string",
    ],
    [
      ...tokenEdit(
        `resources='["https://fixture.test/mcp",null]'`,
        `resources='["https://fixture.test/mcp"]'`
      ),
      "resources holding a null",
    ],
    [
      `UPDATE oauthClient SET disabled=1 WHERE clientId='${clientId}'`,
      `UPDATE oauthClient SET disabled=0 WHERE clientId='${clientId}'`,
      "disabled client",
    ],
    [
      `UPDATE auth_session SET expiresAt=1 WHERE id='${sessionId}'`,
      `UPDATE auth_session SET expiresAt=${expires} WHERE id='${sessionId}'`,
      "expired sign-in session",
    ],
    [
      `UPDATE agents SET revoked_at=1 WHERE id='${agentId}'`,
      `UPDATE agents SET revoked_at=NULL WHERE id='${agentId}'`,
      "revoked agent",
    ],
    [
      `UPDATE agents SET created_at=1 WHERE id='${agentId}'`,
      `UPDATE agents SET created_at=${Date.now()} WHERE id='${agentId}'`,
      "anonymous agent idle for over a week",
    ],
  ]) {
    await refused(change, restore, reason);
  }
  assert.deepEqual(await api.devices(), [], "restored token still works");
  db.exec(
    `UPDATE oauthAccessToken SET resources='["https://fixture.test/mcp","https://fixture.test/api/auth/oauth2/userinfo"]' WHERE id='${tokenId}'`
  );
  assert.deepEqual(
    await api.devices(),
    [],
    "token also targeting Better Auth's implicit userinfo audience works"
  );
  db.exec(
    `UPDATE oauthAccessToken SET resources='["https://fixture.test/api/auth/oauth2/userinfo"]' WHERE id='${tokenId}'`
  );
  await assert.rejects(
    api.devices(),
    /unauthorized/,
    "userinfo-only token without /mcp audience is refused"
  );
  db.exec(
    `UPDATE oauthAccessToken SET resources='["https://fixture.test/mcp"]' WHERE id='${tokenId}'`
  );
  await assert.rejects(
    new Hither({
      url: "https://fixture.test",
      fetch,
      token: `${token}x`,
    }).devices(),
    /unauthorized/,
    "unknown token"
  );
  db.exec(
    `UPDATE oauthAccessToken SET resources='["https://retired.test/mcp"]' WHERE id='${tokenId}'`
  );
  await assert.rejects(
    new Hither({ url: "https://retired.test", fetch, token }).devices(),
    /unauthorized/,
    "a retired origin's token is refused on that origin"
  );
});
