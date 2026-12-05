import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serializeSignedCookie } from "better-call";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { test } from "vite-plus/test";

import { checkDirectory } from "../../scripts/check-mcp-directory.mjs";
import { clientLookupNotice } from "../support/notify-client-lookups.mjs";
import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

test("directory readiness", async () => {
  // Assertions describe the submission contract before arranging the Worker.
  const messages = {
    registered: "JSON DCR must register the callback",
    accepted:
      "Registered callbacks must authorize with ephemeral loopback ports",
    refused: "Different hosts, paths and non-loopback ports must be refused",
    rotate: "Refresh must rotate the single-use token",
    replay: "Refresh replay must return invalid_grant",
  };
  const directory = await mkdtemp(join(tmpdir(), "directory-readiness-"));
  const built = await bundleTest(
    {
      ...virtualEntry(
        `import worker from './src/server/worker'; import {oauthRoute} from './src/server/oauth/oauth'; import {createAuth} from './src/server/account-auth'; import {notifyClientLookups} from './tests/support/notify-client-lookups.mjs'; export {DeviceConnection, AgentEvents} from './src/server/worker'; export default {async fetch(r,e,c){e={...e,DB:notifyClientLookups(e.DB)}; if(new URL(r.url).pathname!=='/oauth/authorize') return worker.fetch(r,e,c); const s=await createAuth(e).api.getSession({headers:r.headers}); return oauthRoute(r,e,s?{id:s.user.id,email:s.user.email}:null);}};`,
        process.cwd()
      ),
      external: ["cloudflare:workers"],
      platform: "node",
    },
    {
      format: "es",
      codeSplitting: false,
    },
    false
  );
  // Better Auth fixes the MCP resource to BETTER_AUTH_URL, so the server
  // listens on a known free port that the URL can name.
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  // A CIMD client whose fetches the test counts and can hold open, with
  // validators and a freshness lifetime it can shorten.
  const cimdClient = "https://agent.example.com/client.json";
  const metadata = {
    requests: [],
    maxAge: 3600,
    hold: null,
    started: null,
    lookups: 0,
    looked: null,
  };
  const metadataResponse = async (request) => {
    metadata.requests.push(request.headers.get("If-None-Match"));
    metadata.started?.();
    await metadata.hold;
    const headers = {
      ETag: '"v1"',
      "Cache-Control": `max-age=${metadata.maxAge}`,
    };
    if (request.headers.get("If-None-Match") === '"v1"') {
      return new Response(null, { status: 304, headers });
    }
    return Response.json(
      {
        client_id: cimdClient,
        redirect_uris: ["http://localhost:3118/callback"],
        token_endpoint_auth_method: "none",
      },
      { headers }
    );
  };
  const workerOptions = () =>
    convertV4MiniflareOptions({
      modules: true,
      script: built.output[0].code,
      compatibilityDate: "2026-09-28",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port,
      d1Databases: { DB: "directory" },
      durableObjects: {
        DEVICES: "DeviceConnection",
        AGENT_EVENTS: "AgentEvents",
      },
      ratelimits: {
        OAUTH_RATE_LIMIT: {
          namespace_id: "37102",
          simple: { limit: 100, period: 60 },
        },
        WEBHOOK_VERIFY_RATE_LIMIT: {
          namespace_id: "37112",
          simple: { limit: 10, period: 60 },
        },
      },
      async outboundService(request) {
        if (request.url === clientLookupNotice) {
          metadata.lookups++;
          metadata.looked?.();
          return new Response(null, { status: 204 });
        }
        if (request.url === cimdClient) {
          return await metadataResponse(request);
        }
        return Response.json({
          client_id: request.url,
          redirect_uris: [
            "http://localhost:3118/callback",
            "http://127.0.0.1:3118/callback",
          ],
          token_endpoint_auth_method: "none",
        });
      },
      bindings: {
        OPENAI_APPS_CHALLENGE: "synthetic-challenge",
        BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
        BETTER_AUTH_SECRET: "synthetic-oauth-secret-long-enough-for-testing",
      },
      defaultPersistRoot: directory,
    });
  const runtime = new Miniflare(workerOptions());
  try {
    const db = await runtime.getD1Database("DB");
    for (const file of (await readdir("migrations"))
      .filter((f) => f.endsWith(".sql"))
      .toSorted()) {
      await db.exec(
        (await readFile(`migrations/${file}`, "utf-8"))
          .replaceAll(/^--.*$/gm, "")
          .replaceAll("\n", " ")
      );
    }
    await db
      .prepare(
        "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES('owner','Owner','owner@example.test',0,0)"
      )
      .run();
    // Better Auth's consent step reads the person's own session cookie.
    const sessionToken = randomBytes(24).toString("base64url");
    await db
      .prepare(
        "INSERT INTO auth_session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES('owner-session',?,?,0,0,'owner')"
      )
      .bind(Date.now() + 3_600_000, sessionToken)
      .run();
    const sessionCookie = (
      await serializeSignedCookie(
        "better-auth.session_token",
        sessionToken,
        "synthetic-oauth-secret-long-enough-for-testing"
      )
    ).split(";")[0];
    const origin = (await runtime.ready).origin;
    const request = async (url, init) => await fetch(url, init);
    const form = (body) => ({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
      redirect: "manual",
    });
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const callbacks = [
      "https://claude.ai/api/mcp/auth_callback",
      "http://localhost:3118/callback",
      "http://127.0.0.1:3118/callback",
      "https://client.example.com:8443/callback",
    ];
    const registered = await request(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: callbacks }),
    });
    assert.equal(registered.status, 201, messages.registered);
    const { client_id } = await registered.json();
    const authorize = async (redirect_uri, clientId = client_id) =>
      request(
        `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri, response_type: "code", code_challenge_method: "S256", code_challenge: challenge, resource: `${origin}/mcp`, scope: "mcp" })}`
      );
    for (const uri of [
      callbacks[0],
      "http://localhost:49152/callback",
      "http://127.0.0.1:49153/callback",
    ]) {
      assert.equal((await authorize(uri)).status, 200, messages.accepted);
    }
    for (const uri of [
      "http://localhost:49152/other",
      "http://localhost:49152/callback?extra=1",
      "https://localhost:49152/callback",
      "https://client.example.com:9443/callback",
      "https://client.example.com:8443/other",
    ]) {
      assert.equal((await authorize(uri)).status, 400, messages.refused);
    }
    for (const redirect_uri of [
      "http://localhost:49152/callback",
      "http://127.0.0.1:49153/callback",
    ]) {
      const response = await request(
        `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({ client_id: "https://client.example.com/metadata.json", redirect_uri, response_type: "code", code_challenge_method: "S256", code_challenge: challenge, resource: `${origin}/mcp` })}`
      );
      assert.equal(
        response.status,
        200,
        "CIMD callbacks must use the same loopback port rule"
      );
    }
    const localhostRegistration = await request(
      `${origin}/api/auth/oauth2/register`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://localhost:3118/callback"],
        }),
      }
    );
    const localhostClient = await localhostRegistration.json();
    const differentHost = await request(
      `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({ client_id: localhostClient.client_id, redirect_uri: "http://127.0.0.1:49152/callback", response_type: "code", code_challenge_method: "S256", code_challenge: challenge, resource: `${origin}/mcp` })}`
    );
    assert.equal(
      differentHost.status,
      400,
      "Loopback host aliases must be registered separately"
    );
    const issueToken = async (clientId, redirectUri) => {
      const consent = await (
        await request(
          `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", code_challenge_method: "S256", code_challenge: challenge, resource: `${origin}/mcp`, scope: "mcp" })}`
        )
      ).json();
      const approved = await request(`${origin}/oauth/authorize`, {
        ...form({ request_id: consent.requestId, decision: "allow" }),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: origin,
          Cookie: `hither_oauth=${consent.requestId}; ${sessionCookie}`,
        },
      });
      assert.equal(approved.status, 303, "Account consent must issue a code");
      const code = new URL(approved.headers.get("Location")).searchParams.get(
        "code"
      );
      return await (
        await request(
          `${origin}/api/auth/oauth2/token`,
          form({
            grant_type: "authorization_code",
            client_id: clientId,
            code,
            redirect_uri: redirectUri,
            resource: `${origin}/mcp`,
            code_verifier: verifier,
          })
        )
      ).json();
    };
    const token = await issueToken(client_id, callbacks[0]);
    const directoryTools = await checkDirectory(origin, token.access_token);
    const desktop = directoryTools.find((tool) => tool.name === "desktop");
    assert.ok(desktop?.title, "Desktop has a directory title");
    assert.deepEqual(
      desktop.annotations,
      { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      "Desktop declares mutating external effects"
    );
    const failed = await request(`${origin}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "devices",
          arguments: { action: "status", connectionId: crypto.randomUUID() },
        },
      }),
    });
    const failure = (await failed.json()).result;
    assert.equal(
      failure.isError,
      true,
      "Missing connection must return a tool error"
    );
    assert.match(
      failure.content[0].text,
      /connection_not_found/,
      "Tool error must identify the missing connection"
    );
    const refresh = async () =>
      request(
        `${origin}/api/auth/oauth2/token`,
        form({
          grant_type: "refresh_token",
          client_id,
          refresh_token: token.refresh_token,
          resource: `${origin}/mcp`,
        })
      );
    const rotated = await (await refresh()).json();
    assert.ok(
      rotated.refresh_token && rotated.refresh_token !== token.refresh_token,
      messages.rotate
    );
    assert.equal(
      (await (await refresh()).json()).error,
      "invalid_grant",
      messages.replay
    );
    const challengeResponse = await request(
      `${origin}/.well-known/openai-apps-challenge`
    );
    assert.equal(
      await challengeResponse.text(),
      "synthetic-challenge",
      "Challenge must be exact"
    );
    assert.match(
      challengeResponse.headers.get("Content-Type"),
      /^text\/plain/,
      "Challenge must be text"
    );
    // CIMD freshness lives in isolate memory and the client row in D1, so a
    // warm isolate checks the row without fetching the document again.
    const cimdToken = await issueToken(
      cimdClient,
      "http://localhost:3118/callback"
    );
    const devices = async () =>
      (
        await request(`${origin}/api/devices`, {
          headers: { Authorization: `Bearer ${cimdToken.access_token}` },
        })
      ).status;
    const checkClient = async () =>
      (await authorize("http://localhost:3118/callback", cimdClient)).status;
    const fetchedBefore = metadata.requests.length;
    assert.equal(await devices(), 200, "A CIMD token authenticates");
    assert.equal(await checkClient(), 200);
    assert.equal(
      metadata.requests.length,
      fetchedBefore,
      "A fresh CIMD document is not fetched again"
    );
    // Requests that miss the cache together share one fetch. The first one
    // starts it and holds it open until the second has read the client row,
    // after which the second reaches CIMD with no further I/O.
    const together = async () => {
      let release;
      metadata.hold = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise((resolve) => {
        metadata.started = resolve;
      });
      const before = metadata.requests.length;
      const read = metadata.lookups;
      const owner = checkClient();
      await started;
      const joined = new Promise((resolve) => {
        metadata.looked = () => {
          if (metadata.lookups >= read + 2) {
            resolve();
          }
        };
      });
      const joiner = checkClient();
      await joined;
      release();
      metadata.hold = null;
      metadata.started = null;
      metadata.looked = null;
      return {
        statuses: await Promise.all([owner, joiner]),
        validators: metadata.requests.slice(before),
      };
    };
    metadata.maxAge = 0;
    await runtime.setOptions(workerOptions());
    assert.deepEqual(
      await together(),
      { statuses: [200, 200], validators: [null] },
      "A cold isolate fetches once for concurrent requests"
    );
    assert.deepEqual(
      await together(),
      { statuses: [200, 200], validators: ['"v1"'] },
      "An expired document is revalidated once, and a 304 keeps it"
    );
    metadata.maxAge = 3600;
    const revoked = await request(
      `${origin}/api/auth/oauth2/revoke`,
      form({ token: cimdToken.refresh_token, client_id: cimdClient })
    );
    assert.equal(revoked.status, 200, await revoked.clone().text());
    assert.equal(await devices(), 401, "Revocation applies on the next call");
    await runtime.setOptions(
      convertV4MiniflareOptions({
        modules: true,
        script: built.output[0].code,
        compatibilityDate: "2026-09-28",
        compatibilityFlags: ["nodejs_compat"],
        port: 0,
        d1Databases: { DB: "directory" },
        durableObjects: {
          DEVICES: "DeviceConnection",
          AGENT_EVENTS: "AgentEvents",
        },
        bindings: {
          BETTER_AUTH_URL: "https://test.example",
          BETTER_AUTH_SECRET: "synthetic-oauth-secret-long-enough-for-testing",
        },
        defaultPersistRoot: directory,
      })
    );
    assert.equal(
      (
        await runtime.dispatchFetch(
          "https://test.example/.well-known/openai-apps-challenge"
        )
      ).status,
      404,
      "Unset challenge must be absent"
    );
    console.log(
      "PASS: directory tool metadata, OAuth discovery, DCR callbacks, loopback ports, refresh rotation and domain verification"
    );
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
