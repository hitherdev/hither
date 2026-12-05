import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { workerFixture } from "../support/worker-fixture.mjs";

test("oauth client", async () => {
  const { db, env, oauthRoute } = await workerFixture();
  const origin = "https://service.example.com";
  env.BETTER_AUTH_URL = origin;
  // CIMD caches a resolved client and spaces refetches of one URL, so each
  // case publishes its own metadata document.
  let cases = 0;
  let client = "https://client.example.com/metadata.json";
  const nextClient = () => {
    client = `https://client.example.com/metadata-${++cases}.json`;
    return client;
  };
  const redirect = "https://app.example.com/callback";
  const query = {
    client_id: client,
    redirect_uri: redirect,
    response_type: "code",
    resource: `${origin}/mcp`,
    code_challenge_method: "S256",
    code_challenge: "a".repeat(43),
    state: "PRIVATE_STATE",
  };
  let authorizationCases = 0;
  const begin = async (overrides = {}) =>
    oauthRoute(
      new Request(
        `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({
          ...query,
          client_id: client,
          ...overrides,
        })}`,
        {
          headers: {
            "CF-Connecting-IP": `2001:db8::${(++authorizationCases).toString(16)}`,
          },
        }
      ),
      env
    );
  // Accepted metadata sends the browser on to the signed consent page.
  const accepted = async (overrides) => {
    const started = await begin(overrides);
    const location = started.headers.get("Location");
    if (started.status !== 302 || !location?.startsWith("/oauth/authorize?")) {
      return null;
    }
    return await oauthRoute(new Request(new URL(location, origin)), env);
  };
  const valid = () => ({
    client_id: client,
    client_name: "Synthetic <script>",
    redirect_uris: [redirect],
  });
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (s) => logs.push(s);
  let response;
  let count = 0;
  globalThis.fetch = async (url, options) => {
    count++;
    assert.equal(url, client);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, undefined);
    assert.ok(options.signal);
    if (response instanceof Error) {
      throw response;
    }
    return response();
  };
  try {
    for (const id of [
      "file:///etc/passwd",
      "http://client.example.com/meta",
      "https://127.0.0.1/meta",
      "https://2130706433/meta",
      "https://0x7f000001/meta",
      "https://[::1]/meta",
      "https://[::ffff:127.0.0.1]/meta",
      "https://localhost/meta",
      "https://internal/meta",
      "https://metadata.google.internal/meta",
      "https://client.local/meta",
      "https://service.example.com/meta",
      "https://user:pass@client.example.com/meta",
      "https://client.example.com/meta#fragment",
      "https://client.example.com/meta#",
      "https://client.example.com/a/../metadata",
      "https://client.example.com/a/%2e%2e/metadata",
      "https://nested.service.example.com/metadata",
      "https://client.example.com:8443/meta",
      "https://client.example.com/",
    ]) {
      assert.equal((await begin({ client_id: id })).status, 400);
    }
    assert.equal(count, 0, "Unsafe destinations never reach fetch");
    for (const status of [301, 302, 303, 307, 308, 404, 500]) {
      nextClient();
      response = () =>
        new Response(null, {
          status,
          headers: { Location: "http://127.0.0.1/private" },
        });
      assert.equal((await begin()).status, 400);
    }
    for (const make of [
      () =>
        new Response("not json", {
          headers: { "Content-Type": "application/json" },
        }),
      () =>
        Response.json({
          ...valid(),
          client_id: "https://wrong.example.com/metadata",
        }),
      () =>
        Response.json({
          ...valid(),
          token_endpoint_auth_method: "private_key_jwt",
        }),
      () =>
        Response.json({
          ...valid(),
          redirect_uris: ["https://app.example.com/cb#fragment"],
        }),
      () =>
        Response.json({
          ...valid(),
          redirect_uris: ["https://app.example.com/cb#"],
        }),
      () => Response.json({ ...valid(), client_name: "x".repeat(6000) }),
      // A JSON body without a JSON content type must be rejected.
      // oxlint-disable-next-line unicorn/prefer-response-static-json
      () => new Response(JSON.stringify(valid())),
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(" ".repeat(6000)));
              controller.close();
            },
          }),
          { headers: { "Content-Type": "application/json" } }
        ),
    ]) {
      nextClient();
      response = make;
      assert.equal((await begin()).status, 400);
    }
    nextClient();
    response = () =>
      Response.json({
        ...valid(),
        grant_types: [
          "authorization_code",
          "refresh_token",
          "urn:ietf:params:oauth:grant-type:jwt-bearer",
        ],
        response_types: ["code", "future_response"],
        future_metadata: "ignored",
      });
    assert.equal(
      (await accepted())?.status,
      200,
      "Published capabilities may add grants and responses while supporting authorization code"
    );
    for (const capabilities of [
      { grant_types: ["urn:ietf:params:oauth:grant-type:jwt-bearer"] },
      { response_types: ["future_response"] },
    ]) {
      nextClient();
      response = () => Response.json({ ...valid(), ...capabilities });
      assert.equal(
        (await begin()).status,
        400,
        "Published capabilities must support our authorization code flow"
      );
    }
    nextClient();
    response = new DOMException("PRIVATE_TIMEOUT_DETAILS", "TimeoutError");
    assert.equal(
      (await begin()).status,
      400,
      "A metadata timeout fails closed"
    );
    nextClient();
    response = () =>
      Response.json({
        ...valid(),
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        token_endpoint_auth_method: "private_key_jwt",
        jwks_uri: "https://elsewhere.example.com/jwks",
      });
    assert.equal(
      (await begin()).status,
      400,
      "A jwks_uri on another origin than the client ID is refused"
    );
    nextClient();
    response = () =>
      Response.json({
        ...valid(),
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        token_endpoint_auth_method: "private_key_jwt",
        jwks_uri: "https://client.example.com/jwks",
      });
    assert.equal(
      (await accepted())?.status,
      200,
      "A client declaring private_key_jwt with a same-origin jwks_uri is accepted; its key set is fetched only at the token endpoint"
    );
    nextClient();
    response = () =>
      Response.json({
        ...valid(),
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
      });
    assert.equal(
      (await begin()).status,
      400,
      "A client offering only private_key_jwt without keys fails closed"
    );
    nextClient();
    response = () => Response.json(valid());
    const exact = await begin({ redirect_uri: `${redirect}?extra=yes` });
    assert.equal(exact.status, 400);
    const page = await accepted();
    assert.equal(page?.status, 200);
    assert.match(page.headers.get("Content-Type"), /application\/json/);
    const data = await page.json();
    const html = JSON.stringify(data);
    assert.ok(html.includes("client.example.com"));
    assert.ok(html.includes("app.example.com"));
    assert.equal(
      data.clientName,
      valid().client_name,
      "Backend returns data; web rendering owns HTML escaping"
    );
    assert.equal(
      (
        await oauthRoute(
          new Request(
            `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({
              ...query,
              client_id: client,
            })}&client_id=second`
          ),
          env
        )
      ).status,
      400
    );
    const countBefore = count;
    const registered = await oauthRoute(
      new Request(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Synthetic",
          redirect_uris: [redirect],
        }),
      }),
      env
    );
    assert.equal(registered.status, 201);
    assert.equal(
      count,
      countBefore,
      "Registration never fetches arbitrary metadata or logos"
    );
    db.exec(
      "WITH RECURSIVE n(i) AS (SELECT (SELECT count(*) FROM oauthClient)+1 UNION ALL SELECT i+1 FROM n WHERE i<10000) INSERT INTO oauthClient(id,clientId,redirectUris) SELECT 'synthetic_'||i,'synthetic_'||i,'[]' FROM n"
    );
    const full = await oauthRoute(
      new Request(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Synthetic",
          redirect_uris: [redirect],
        }),
      }),
      env
    );
    assert.equal(full.status, 503);
    assert.equal((await full.json()).reason, "registration_capacity_reached");
    assert.equal(
      db.prepare("SELECT COUNT(*) n FROM oauthClient").get().n,
      10_000
    );
    const serialized = JSON.stringify(logs);
    for (const secret of [
      client,
      redirect,
      "PRIVATE_STATE",
      "PRIVATE_TIMEOUT_DETAILS",
      "Synthetic <script>",
    ]) {
      assert.ok(!serialized.includes(secret));
    }
    console.log(
      "PASS: metadata SSRF URL defenses, redirects, malformed/type/size/timeout errors, exact callbacks, duplicate parameters, escaped consent, registration capacity and redacted diagnostics"
    );
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    db.close();
  }
});
