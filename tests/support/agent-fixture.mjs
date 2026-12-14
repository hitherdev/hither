import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { serializeSignedCookie } from "better-call";

import { oauthTokenFixture } from "./oauth-token-fixture.mjs";

export function agentFixture(fixture, origin = "https://fixture.test") {
  const { db, env, fetch, oauthRoute } = fixture;
  async function api(path, token, input, method = "POST", headers = {}) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(input ?? {}) }),
    });
    return { status: response.status, body: await response.json() };
  }
  function anonymous(name = "Fixture agent") {
    const agentId = randomUUID();
    db.prepare(
      "INSERT INTO agents(id,kind,name,created_at) VALUES(?,'anonymous_oauth',?,?)"
    ).run(agentId, name, Date.now());
    return oauthTokenFixture(db, agentId, undefined, origin);
  }
  async function connect(token, input = {}) {
    const result = await api("/api/connect/request", token, input);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const human = new URLSearchParams(
      new URL(result.body.setupUrl).hash.slice(1)
    ).get("key");
    const view = await api("/api/connect/view", human);
    assert.equal(view.status, 200);
    return { ...result.body, human, code: view.body.code };
  }
  let accountFlows = 0;
  async function account(
    name = "Account agent",
    accountId = randomUUID(),
    requestedClientId = null,
    // Answers the Connect screen: receives its data and a submit function
    // taking extra form fields, and returns the accepted response.
    consent = async (_page, submit) => await submit({})
  ) {
    db.prepare(
      "INSERT OR IGNORE INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)"
    ).run(
      accountId,
      "Owner",
      `${accountId}@example.test`,
      Date.now(),
      Date.now()
    );
    env.BETTER_AUTH_URL = origin;
    const cookie = await sessionCookie(fixture, accountId);
    const user = { id: accountId, email: `${accountId}@example.test` };
    const ip = `2001:db8:1::${(++accountFlows).toString(16)}`;
    const oauth = async (path, init = {}) =>
      await oauthRoute(
        new Request(origin + path, {
          ...init,
          headers: {
            Origin: origin,
            Cookie: cookie,
            "CF-Connecting-IP": ip,
            ...init.headers,
          },
        }),
        env,
        user
      );
    const callback = "http://127.0.0.1:12345/callback";
    let clientId = requestedClientId;
    if (!clientId) {
      const registration = await oauth("/api/auth/oauth2/register", {
        method: "POST",
        body: JSON.stringify({
          client_name: name,
          redirect_uris: [callback],
          token_endpoint_auth_method: "none",
        }),
        headers: { "Content-Type": "application/json" },
      });
      assert.equal(registration.status, 201);
      clientId = (await registration.json()).client_id;
    }
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      resource: `${origin}/mcp`,
    });
    const started = await oauth(`/api/auth/oauth2/authorize?${query}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(started.status, 302, await started.clone().text());
    // An account that already consented to this client goes straight back
    // to the client with a code.
    let location = new URL(started.headers.get("Location"), origin);
    if (location.origin === origin) {
      const page = await oauth(location.pathname + location.search);
      assert.equal(page.status, 200);
      const data = await page.json();
      const id = data.requestId;
      const submit = async (fields) =>
        await oauth("/oauth/authorize", {
          method: "POST",
          headers: { Origin: origin, Cookie: `${cookie}; hither_oauth=${id}` },
          body: new URLSearchParams({
            request_id: id,
            decision: "allow",
            ...fields,
          }),
        });
      const approved = await consent(data, submit);
      assert.equal(approved.status, 303, await approved.clone().text());
      location = new URL(approved.headers.get("Location"));
    }
    const exchanged = await oauth("/api/auth/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: callback,
        resource: `${origin}/mcp`,
        code_verifier: verifier,
        code: location.searchParams.get("code"),
      }),
    });
    assert.equal(exchanged.status, 200);
    const credential = await exchanged.json();
    const agent = db
      .prepare(
        "SELECT a.* FROM agents a JOIN oauth_agents o ON o.agent_id=a.id WHERE o.user_id=? AND o.client_id=?"
      )
      .get(accountId, clientId);
    return {
      ...credential,
      token: credential.access_token,
      agentId: agent.id,
      accountId,
      clientId,
    };
  }
  return { api, anonymous, connect, account };
}

/** A signed Better Auth session cookie for an existing auth_user. */
export async function sessionCookie({ db, env }, userId) {
  const token = randomUUID();
  db.prepare(
    "INSERT INTO auth_session(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)"
  ).run(
    randomUUID(),
    token,
    userId,
    Date.now() + 86_400_000,
    Date.now(),
    Date.now()
  );
  return (
    await serializeSignedCookie(
      "__Secure-better-auth.session_token",
      token,
      env.BETTER_AUTH_SECRET
    )
  ).split(";")[0];
}
