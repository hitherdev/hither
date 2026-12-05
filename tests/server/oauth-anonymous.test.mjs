import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { test } from "vite-plus/test";

import { agentFixture } from "../support/agent-fixture.mjs";
import {
  siteverifyResponse,
  turnstileProof,
  turnstileSecretKey,
  turnstileSiteKey,
} from "../support/turnstile.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("oauth anonymous", async () => {
  const fixture = await workerFixture();
  const { db, env, oauthRoute, confirmAgentClaim } = fixture;
  const origin = "https://anonymous.fixture.test";
  env.BETTER_AUTH_URL = origin;
  const { api, account, connect } = agentFixture(fixture, origin);
  env.DEVICES = {
    getByName: () => ({
      connected: async () => true,
      revokeSessions: async () => {},
    }),
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  let provider = "valid";
  globalThis.fetch = async (input, init) => {
    assert.equal(
      String(input),
      "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    );
    assert.equal(init.redirect, "manual");
    const request = new Request(input, init);
    assert.equal(
      request.headers.get("Authorization"),
      null,
      "Browser credentials never reach Siteverify"
    );
    assert.equal(request.headers.get("Cookie"), null);
    requests.push(await request.clone().text());
    if (provider === "network") {
      throw new Error("PRIVATE_PROVIDER_ERROR");
    }
    if (provider === "malformed") {
      return new Response("bad JSON");
    }
    if (provider === "oversized") {
      return new Response("x".repeat(5121));
    }
    if (provider === "redirect") {
      return Response.redirect("https://attacker.test/verify", 302);
    }
    if (provider === "unavailable") {
      return new Response(null, { status: 503 });
    }
    return await siteverifyResponse(input, init);
  };
  let guestFlows = 0;
  const oauth = async (path, init = {}) =>
    await oauthRoute(
      new Request(origin + path, {
        ...init,
        headers: {
          ...init.headers,
          "CF-Connecting-IP": `2001:db8:2::${guestFlows.toString(16)}`,
        },
      }),
      env
    );
  const form = async (path, fields, headers = {}) =>
    await oauth(path, {
      method: "POST",
      headers,
      body: new URLSearchParams(fields),
    });
  const callback = "http://127.0.0.1:12345/callback";
  async function begin(requestedClientId = null) {
    guestFlows++;
    let clientId = requestedClientId;
    if (!clientId) {
      const registered = await oauth("/api/auth/oauth2/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Anonymous Codex",
          redirect_uris: [callback],
        }),
      });
      clientId = (await registered.json()).client_id;
    }
    const verifier = randomBytes(32).toString("base64url");
    const page = await oauth(
      `/api/auth/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: "code", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"), resource: `${origin}/mcp` })}`
    );
    assert.equal(page.status, 302, await page.clone().text());
    const consent = new URL(page.headers.get("Location"), origin);
    const data = await (await oauth(consent.pathname + consent.search)).json();
    return { id: data.requestId, clientId, verifier };
  }
  async function approve(
    start,
    proof = turnstileProof(start.id, new URL(origin).hostname)
  ) {
    return await form(
      "/oauth/authorize",
      {
        request_id: start.id,
        decision: "anonymous",
        "cf-turnstile-response": proof,
      },
      { Origin: origin, Cookie: `hither_oauth=${start.id}` }
    );
  }
  async function exchange(start, approval) {
    assert.equal(approval.status, 303, await approval.clone().text());
    const response = await form("/api/auth/oauth2/token", {
      grant_type: "authorization_code",
      code: new URL(approval.headers.get("Location")).searchParams.get("code"),
      client_id: start.clientId,
      redirect_uri: callback,
      resource: `${origin}/mcp`,
      code_verifier: start.verifier,
    });
    assert.equal(response.status, 200);
    return await response.json();
  }
  const refresh = async (start, token) =>
    await form("/api/auth/oauth2/token", {
      grant_type: "refresh_token",
      refresh_token: token,
      client_id: start.clientId,
      resource: `${origin}/mcp`,
    });
  async function confirm(key, accountId) {
    try {
      return await confirmAgentClaim(
        new Request(`${origin}/api/agent-claims/confirm`, {
          method: "POST",
          headers: { Origin: origin },
          body: JSON.stringify({ key }),
        }),
        env,
        accountId
      );
    } catch (error) {
      return Response.json({ error: error.message }, { status: error.status });
    }
  }

  try {
    const start = await begin();
    assert.equal(
      (await approve(start)).status,
      503,
      "Missing Turnstile configuration cannot issue an anonymous identity"
    );
    env.TURNSTILE_SITE_KEY = turnstileSiteKey;
    env.TURNSTILE_SECRET_KEY = turnstileSecretKey;
    assert.equal(
      (await approve(start, "")).status,
      403,
      "A widget alone is not approval without a verification response"
    );
    for (const invalid of [
      { success: false },
      { hostname: "attacker.test" },
      { action: "other" },
      { cdata: "another-request" },
    ]) {
      assert.equal(
        (
          await approve(
            start,
            turnstileProof(start.id, new URL(origin).hostname, invalid)
          )
        ).status,
        403,
        "Siteverify success, hostname, action and request binding are all required"
      );
    }
    for (provider of [
      "network",
      "malformed",
      "oversized",
      "redirect",
      "unavailable",
    ]) {
      const failed = await approve(start);
      assert.equal(
        failed.status,
        503,
        "Provider failure refuses issuance without exposing private diagnostics"
      );
      assert.ok(!(await failed.text()).includes("PRIVATE_PROVIDER_ERROR"));
    }
    provider = "valid";
    assert.equal(
      db.prepare("SELECT count(*) n FROM agents").get().n,
      0,
      "Rejected verification creates no identity or credential"
    );
    const credential = await exchange(start, await approve(start));
    assert.match(credential.access_token, /^hither_at_/);
    assert.match(credential.refresh_token, /^hither_rt_/);
    assert.equal(
      db.prepare("SELECT token FROM oauthAccessToken").get().token,
      createHash("sha256")
        .update(credential.access_token.slice(10))
        .digest("base64url"),
      "Better Auth stores the issued access token as a hash"
    );
    const verified = requests.length;
    assert.equal(
      (await approve(start)).status,
      400,
      "A submitted authorization cannot issue another identity"
    );
    assert.equal(
      requests.length,
      verified,
      "A submitted authorization does not verify the challenge again"
    );
    const identity = db.prepare("SELECT * FROM agents").get();
    assert.equal(identity.kind, "anonymous_oauth");
    assert.equal(identity.account_id, null);
    assert.deepEqual(
      (await api("/api/devices", credential.access_token, undefined, "GET"))
        .body,
      { devices: [] }
    );
    const connection = await connect(credential.access_token);
    const local = await api("/api/devices/register", null, {
      code: connection.code,
      name: "Computer",
      deviceToken: randomBytes(32).toString("hex"),
    });
    assert.equal(local.status, 201);
    assert.ok(
      db
        .prepare("SELECT access_expires_at FROM connections WHERE id=?")
        .get(connection.connectionId).access_expires_at <=
        Date.now() + 86_400_000
    );
    const rotated = await refresh(start, credential.refresh_token);
    assert.equal(
      rotated.status,
      200,
      "Anonymous OAuth rotates through the same refresh path as account OAuth"
    );
    const next = await rotated.json();
    const before = db
      .prepare("SELECT * FROM connections WHERE id=?")
      .get(connection.connectionId);
    const claim = await api("/api/agents/claim", next.access_token);
    assert.equal(claim.status, 201);
    assert.ok(new URL(claim.body.claimUrl).hash.startsWith("#key="));
    const oldKey = new URLSearchParams(
      new URL(claim.body.claimUrl).hash.slice(1)
    ).get("key");
    const replaced = await api("/api/agents/claim", next.access_token);
    const key = new URLSearchParams(
      new URL(replaced.body.claimUrl).hash.slice(1)
    ).get("key");
    assert.equal(
      (await api("/api/agent-claims/view", oldKey)).status,
      410,
      "Issuing a new claim replaces the previous capability"
    );
    assert.equal(
      (await api("/api/agent-claims/view", key)).body.agentId,
      identity.id
    );
    assert.ok(
      !JSON.stringify(
        db.prepare("SELECT claim_hash FROM agents WHERE id=?").get(identity.id)
      ).includes(key),
      "The claim capability is stored only as a hash"
    );
    const existing = await account(
      "Anonymous Codex",
      randomUUID(),
      start.clientId
    );
    const first = await confirm(key, existing.accountId);
    assert.equal(first.status, 200);
    assert.equal(
      (await confirm(key, existing.accountId)).status,
      410,
      "Claim confirmation is single-use"
    );
    assert.equal(
      db.prepare("SELECT kind FROM agents WHERE id=?").get(identity.id).kind,
      "account"
    );
    assert.equal(
      db.prepare("SELECT claim_hash FROM agents WHERE id=?").get(identity.id)
        .claim_hash,
      null
    );
    assert.deepEqual(
      db
        .prepare("SELECT * FROM connections WHERE id=?")
        .get(connection.connectionId),
      before,
      "Claim changes neither connection expiry nor permissions"
    );
    assert.equal(
      db
        .prepare(
          "SELECT agent_id FROM oauth_agents WHERE user_id=? AND client_id=?"
        )
        .get(existing.accountId, start.clientId).agent_id,
      identity.id,
      "Claim selects the claimed identity for future account/client recovery"
    );
    assert.equal(
      (await api("/api/devices", next.access_token, undefined, "GET")).body
        .devices[0].id,
      local.body.deviceId,
      "Existing access credentials keep working after the identity moves"
    );
    assert.equal(
      (await refresh(start, next.refresh_token)).status,
      200,
      "Existing refresh credentials keep working after claim"
    );
    const recovered = await account(
      "Reauthorized client",
      existing.accountId,
      start.clientId
    );
    assert.equal(
      recovered.agentId,
      identity.id,
      "Reauthorization recovers the claimed identity"
    );
    const replay = await refresh(start, credential.refresh_token);
    assert.equal(replay.status, 400);
    assert.equal(
      (await api("/api/devices", next.access_token, undefined, "GET")).status,
      401,
      "Refresh reuse still revokes the whole family after claim"
    );
    const another = await begin(start.clientId);
    const second = await exchange(another, await approve(another));
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM agents WHERE kind='anonymous_oauth'")
        .get().n,
      1,
      "Fresh anonymous authorization never recovers an old identity by client ID"
    );
    const link = await api("/api/agents/claim", second.access_token);
    const expiredKey = new URLSearchParams(
      new URL(link.body.claimUrl).hash.slice(1)
    ).get("key");
    db.prepare(
      "UPDATE agents SET claim_expires_at=0 WHERE kind='anonymous_oauth'"
    ).run();
    assert.equal((await confirm(expiredKey, existing.accountId)).status, 410);
    const liveClaim = await api("/api/agents/claim", second.access_token);
    const revokedKey = new URLSearchParams(
      new URL(liveClaim.body.claimUrl).hash.slice(1)
    ).get("key");
    db.prepare("UPDATE agents SET revoked_at=? WHERE id=?").run(
      Date.now(),
      (await api("/api/agent-claims/view", revokedKey)).body.agentId
    );
    assert.equal(
      (await confirm(revokedKey, existing.accountId)).status,
      410,
      "Revoking the agent before confirmation makes the claim unusable"
    );
    assert.equal(
      (await api("/api/agents/claim", existing.token)).status,
      403,
      "Account identities cannot be claimed"
    );
    const raceStart = await begin();
    const raceCredential = await exchange(raceStart, await approve(raceStart));
    const raceLink = await api(
      "/api/agents/claim",
      raceCredential.access_token
    );
    const raceKey = new URLSearchParams(
      new URL(raceLink.body.claimUrl).hash.slice(1)
    ).get("key");
    const raceAgent = (await api("/api/agent-claims/view", raceKey)).body
      .agentId;
    // Revoke between confirm's lookup and its guarded write.
    const oldPrepare = env.DB.prepare;
    env.DB.prepare = (query) => {
      if (/^update "agents"/i.test(query)) {
        db.prepare("UPDATE agents SET revoked_at=1 WHERE id=?").run(raceAgent);
      }
      return oldPrepare(query);
    };
    try {
      assert.equal(
        (await confirm(raceKey, existing.accountId)).status,
        410,
        "Revocation between lookup and the confirmation write wins atomically"
      );
    } finally {
      env.DB.prepare = oldPrepare;
    }
    assert.equal(
      db.prepare("SELECT kind FROM agents WHERE id=?").get(raceAgent).kind,
      "anonymous_oauth"
    );
    const competing = await begin();
    const competingToken = await exchange(competing, await approve(competing));
    const competingLink = await api(
      "/api/agents/claim",
      competingToken.access_token
    );
    const competingKey = new URLSearchParams(
      new URL(competingLink.body.claimUrl).hash.slice(1)
    ).get("key");
    const otherOwner = await account("Other owner");
    const confirmations = await Promise.all([
      confirm(competingKey, existing.accountId),
      confirm(competingKey, otherOwner.accountId),
    ]);
    assert.equal(
      confirmations.filter((r) => r.status === 200).length,
      1,
      "Concurrent claims have exactly one account owner"
    );
    assert.equal(confirmations.filter((r) => r.status === 410).length, 1);
    const stale = await begin();
    const staleTokens = await exchange(stale, await approve(stale));
    const staleSubject = db
      .prepare("SELECT * FROM oauth_agents WHERE client_id=?")
      .get(stale.clientId);
    db.prepare("UPDATE agents SET idle_since=? WHERE id=?").run(
      Date.now() - 8 * 86_400_000,
      staleSubject.agent_id
    );
    assert.equal(
      (await api("/api/devices", staleTokens.access_token, undefined, "GET"))
        .status,
      401,
      "Seven-day idle expiry blocks access before cleanup"
    );
    assert.equal(
      (await refresh(stale, staleTokens.refresh_token)).status,
      400,
      "Seven-day idle expiry blocks refresh before cleanup"
    );
    await fixture.scheduled();
    assert.equal(
      db.prepare("SELECT id FROM agents WHERE id=?").get(staleSubject.agent_id),
      undefined,
      "Idle cleanup deletes the anonymous agent"
    );
    assert.equal(
      db
        .prepare("SELECT id FROM auth_user WHERE id=?")
        .get(staleSubject.user_id),
      undefined,
      "Idle cleanup deletes the placeholder guest user"
    );
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM oauthAccessToken WHERE userId=?")
        .get(staleSubject.user_id).n,
      0,
      "Idle cleanup deletes the guest access tokens"
    );
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM oauthRefreshToken WHERE userId=?")
        .get(staleSubject.user_id).n,
      0,
      "Idle cleanup deletes the guest refresh tokens"
    );
    console.log(
      "PASS: request-bound Turnstile verification fails closed, anonymous OAuth rotation/reuse, local temporary access, hashed replaceable single-use claims, retained identities/mapping, unchanged connections, credential continuity and complete seven-day guest cleanup"
    );
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
  }
});
