import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { test } from "vite-plus/test";

import { agentFixture, sessionCookie } from "../support/agent-fixture.mjs";
import {
  siteverifyResponse,
  turnstileProof,
  turnstileSiteKey,
  turnstileSecretKey,
} from "../support/turnstile.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("oauth provider", async () => {
  const fixture = await workerFixture();
  const { db, env, oauthRoute, confirmAgentClaim } = fixture;
  const origin = "https://fixture.test";
  const agents = agentFixture(fixture, origin);
  const call = async (path, body) =>
    await oauthRoute(
      new Request(origin + path, {
        method: "POST",
        headers: { Origin: origin },
        body: new URLSearchParams(body),
      }),
      env
    );
  const refresh = async (c) =>
    await call("/api/auth/oauth2/token", {
      grant_type: "refresh_token",
      refresh_token: c.refresh_token,
      client_id: c.clientId,
      resource: `${origin}/mcp`,
    });
  const active = async (token) =>
    (await agents.api("/api/devices", token, {}, "GET")).status;
  const account = await agents.account();
  const cookie = await sessionCookie(fixture, account.accountId);
  const managed = await fixture.fetch(
    `${origin}/api/auth/oauth2/create-client`,
    {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_name: "Synthetic managed client",
        redirect_uris: ["http://127.0.0.1/callback"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    }
  );
  assert.equal(
    managed.status,
    404,
    "A signed-in account cannot bypass public registration through provider management APIs"
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM oauthClient").get().n,
    1,
    "Refusing provider management creates no confidential client"
  );

  assert.match(account.access_token, /^hither_at_/);
  assert.match(account.refresh_token, /^hither_rt_/);
  assert.equal(account.expires_in, 3600, "Access tokens last one hour");
  assert.equal(
    await active(account.token),
    200,
    "An account token resolves through its subject mapping"
  );
  const rotated = await refresh(account);
  assert.equal(rotated.status, 200, await rotated.clone().text());
  const replacement = await rotated.json();
  assert.notEqual(
    replacement.refresh_token,
    account.refresh_token,
    "Refresh rotates the token"
  );
  assert.equal(
    (await refresh(account)).status,
    400,
    "Replaying a spent refresh is refused"
  );
  assert.equal(
    await active(replacement.access_token),
    401,
    "Replay revokes the replacement access token immediately"
  );
  const ended = await agents.account("Ended");
  db.prepare(
    "UPDATE agents SET revoked_at=? WHERE id=(SELECT agent_id FROM oauth_agents WHERE client_id=?)"
  ).run(Date.now(), ended.clientId);
  const endedRefresh = await refresh(ended);
  assert.equal(
    (await endedRefresh.json()).error,
    "invalid_grant",
    "An agent that is no longer live cannot refresh"
  );
  const second = await agents.account("Revocable");
  assert.equal(
    (
      await call("/api/auth/oauth2/revoke", {
        token: second.refresh_token,
        client_id: second.clientId,
      })
    ).status,
    200
  );
  assert.equal(
    await active(second.access_token),
    401,
    "Revocation cuts off a live access token"
  );

  const originalFetch = globalThis.fetch;
  env.TURNSTILE_SITE_KEY = turnstileSiteKey;
  env.TURNSTILE_SECRET_KEY = turnstileSecretKey;
  const clientId = "https://client.example.com/metadata.json";
  const callback = "http://127.0.0.1:47123/callback";
  let metadataFetches = 0;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("challenges.cloudflare.com")) {
      return siteverifyResponse(input, init);
    }
    assert.equal(String(input), clientId, "CIMD only fetches the metadata URL");
    assert.equal(init.redirect, "manual", "Metadata redirects are refused");
    const sent = new Headers(init.headers);
    assert.ok(
      !sent.has("Authorization") && !sent.has("Cookie"),
      "No incoming credentials are forwarded"
    );
    metadataFetches++;
    return Response.json({
      client_id: clientId,
      client_name: "Published client",
      redirect_uris: ["http://127.0.0.1/callback"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none"],
      grant_types: ["authorization_code", "refresh_token", "extra"],
      response_types: ["code", "extra"],
    });
  };
  try {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      resource: `${origin}/mcp`,
      scope: "mcp offline_access",
    });
    const start = await oauthRoute(
      new Request(`${origin}/api/auth/oauth2/authorize?${query}`),
      env
    );
    assert.equal(start.status, 302, await start.clone().text());
    const page = await oauthRoute(
      new Request(new URL(start.headers.get("Location"), origin)),
      env
    );
    assert.equal(page.status, 200, await page.clone().text());
    const { requestId: id } = await page.json();
    const approve = async (proof) =>
      oauthRoute(
        new Request(`${origin}/oauth/authorize`, {
          method: "POST",
          headers: { Origin: origin, Cookie: `hither_oauth=${id}` },
          body: new URLSearchParams({
            request_id: id,
            decision: "anonymous",
            "cf-turnstile-response": proof,
          }),
        }),
        env
      );
    assert.equal(
      (await approve("invalid")).status,
      403,
      "Guest consent requires a valid Turnstile challenge"
    );
    const consent = await approve(turnstileProof(id, new URL(origin).hostname));
    assert.equal(consent.status, 303, await consent.clone().text());
    const exchange = await call("/api/auth/oauth2/token", {
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: callback,
      resource: `${origin}/mcp`,
      code_verifier: verifier,
      code: new URL(consent.headers.get("Location")).searchParams.get("code"),
    });
    assert.equal(exchange.status, 200, await exchange.clone().text());
    const guest = await exchange.json();
    assert.equal(
      await active(guest.access_token),
      200,
      "Guest consent issues a working CIMD token with any loopback port"
    );
    const row = db
      .prepare(
        "SELECT a.*,o.user_id FROM agents a JOIN oauth_agents o ON o.agent_id=a.id WHERE a.kind='anonymous_oauth'"
      )
      .get();
    assert.equal(
      db.prepare("SELECT isGuest FROM auth_user WHERE id=?").get(row.user_id)
        .isGuest,
      1
    );
    const claim = await agents.api("/api/agents/claim", guest.access_token, {});
    assert.equal(claim.status, 201, JSON.stringify(claim.body));
    const key = new URLSearchParams(
      new URL(claim.body.claimUrl).hash.slice(1)
    ).get("key");
    const claimed = await confirmAgentClaim(
      new Request(`${origin}/api/agent-claims/confirm`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      }),
      env,
      second.accountId
    );
    assert.equal(claimed.status, 200, await claimed.clone().text());
    assert.equal(
      await active(guest.access_token),
      200,
      "Claiming preserves the guest token subject and agent"
    );
    assert.equal(
      (await refresh({ ...guest, clientId })).status,
      200,
      "Claiming preserves refresh tokens"
    );
    assert.ok(metadataFetches > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const authorize = async (resource) =>
    await oauthRoute(
      new Request(
        `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({
          client_id: account.clientId,
          redirect_uri: "http://127.0.0.1:12345/callback",
          response_type: "code",
          code_challenge_method: "S256",
          code_challenge: "a".repeat(43),
          resource,
        })}`
      ),
      env
    );
  const foreign = await authorize("https://elsewhere.example/mcp");
  const foreignTarget = foreign.headers.get("Location") ?? "";
  assert.ok(
    !foreignTarget.startsWith("/oauth/authorize") &&
      (foreign.status >= 400 || foreignTarget.includes("error=")),
    "Tokens are only issued for this service's MCP resource"
  );
  console.log(
    "PASS: Better Auth account and Turnstile guest consent, DCR and tolerant CIMD, loopback ports, refresh rotation and replay, immediate revocation, claim preserving tokens, and resource binding"
  );
});
