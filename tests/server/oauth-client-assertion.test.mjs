import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";

import { test } from "vite-plus/test";

import { sessionCookie } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("oauth client assertion", async () => {
  // ChatGPT publishes a metadata document that declares private_key_jwt with a
  // jwks_uri on its own origin, and signs every token request.
  const fixture = await workerFixture();
  const { db, env, oauthRoute } = fixture;
  const origin = "https://oauth-assertion.fixture.test";
  env.BETTER_AUTH_URL = origin;
  const user = { id: randomUUID(), email: "owner@example.test" };
  db.prepare(
    "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)"
  ).run(user.id, "Owner", user.email, Date.now(), Date.now());
  const cookie = await sessionCookie(fixture, user.id);
  const client = "https://chat.example.com/oauth/client.json";
  const jwksUri = "https://chat.example.com/oauth/jwks.json";
  const callback = "https://chat.example.com/connector_oauth_redirect";
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const published = {
    keys: [
      { ...key.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" },
    ],
  };
  const fetched = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    if (String(url) === jwksUri) {
      return Response.json(published);
    }
    return Response.json({
      client_id: client,
      client_name: "Chat",
      redirect_uris: [callback],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      token_endpoint_auth_signing_alg: "RS256",
      grant_types: ["authorization_code", "refresh_token"],
      jwks_uri: jwksUri,
    });
  };

  function assertion(privateKey = key.privateKey) {
    const encode = (value) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: "RS256", kid: "k1", typ: "JWT" })}.${encode({
      iss: client,
      sub: client,
      aud: `${origin}/api/auth/oauth2/token`,
      jti: randomUUID(),
      iat: now,
      exp: now + 60,
    })}`;
    return `${input}.${sign("sha256", Buffer.from(input), privateKey).toString("base64url")}`;
  }

  async function call(path, init = {}, extraCookie = "") {
    const headers = new Headers(init.headers);
    headers.set("Cookie", [cookie, extraCookie].filter(Boolean).join("; "));
    return await oauthRoute(
      new Request(origin + path, { ...init, headers }),
      env,
      user
    );
  }

  async function token(fields, signedWith) {
    const body = new URLSearchParams({ client_id: client, ...fields });
    if (signedWith) {
      body.set(
        "client_assertion_type",
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
      );
      body.set("client_assertion", assertion(signedWith));
    }
    // The client's server calls the token endpoint without browser cookies.
    const response = await oauthRoute(
      new Request(`${origin}/api/auth/oauth2/token`, { method: "POST", body }),
      env
    );
    return { status: response.status, body: await response.json() };
  }

  try {
    const verifier = randomBytes(32).toString("base64url");
    const started = await call(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        client_id: client,
        redirect_uri: callback,
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        scope: "mcp offline_access",
        resource: `${origin}/mcp`,
      })}`
    );
    assert.equal(started.status, 302, await started.clone().text());
    const page = await call(started.headers.get("Location"));
    const id = (await page.json()).requestId;
    const approved = await call(
      "/oauth/authorize",
      {
        method: "POST",
        headers: { Origin: origin },
        body: new URLSearchParams({ request_id: id, decision: "allow" }),
      },
      `hither_oauth=${id}`
    );
    assert.equal(approved.status, 303, await approved.clone().text());
    const code = new URL(approved.headers.get("Location")).searchParams.get(
      "code"
    );
    const exchange = {
      grant_type: "authorization_code",
      redirect_uri: callback,
      resource: `${origin}/mcp`,
      code_verifier: verifier,
      code,
    };
    const unsigned = await token(exchange);
    assert.equal(
      unsigned.body.error,
      "invalid_client",
      "A client that declared private_key_jwt cannot exchange a code without its signature"
    );
    const forged = await token(exchange, stranger.privateKey);
    assert.equal(
      forged.body.error,
      "invalid_client",
      "An assertion signed by a key outside the published key set is refused"
    );
    const signed = await token(exchange, key.privateKey);
    assert.equal(
      signed.status,
      200,
      `A client signing with its published key exchanges the code: ${JSON.stringify(signed.body)}`
    );
    assert.ok(signed.body.access_token?.startsWith("hither_at_"));
    assert.ok(fetched.includes(jwksUri), "The key set came from the jwks_uri");
    const refreshed = await token(
      {
        grant_type: "refresh_token",
        refresh_token: signed.body.refresh_token,
        resource: `${origin}/mcp`,
      },
      key.privateKey
    );
    assert.equal(
      refreshed.status,
      200,
      `A signed refresh succeeds: ${JSON.stringify(refreshed.body)}`
    );
    const registered = await oauthRoute(
      new Request(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Signed host",
          redirect_uris: [callback],
          token_endpoint_auth_method: "private_key_jwt",
          jwks: published,
        }),
      }),
      env
    );
    assert.equal(
      registered.status,
      201,
      `Dynamic registration accepts a private_key_jwt client with its keys: ${await registered.clone().text()}`
    );
    console.log(
      "PASS: a CIMD client declaring private_key_jwt exchanges and refreshes only with assertions signed by its published key set; DCR accepts private_key_jwt"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
