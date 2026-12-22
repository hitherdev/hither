import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";

import { parse } from "jsonc-parser";

import { availablePort } from "../support/live-agent.mjs";
import { bundleTest, virtualEntry } from "../support/rolldown.mjs";
import {
  turnstileSiteKey,
  turnstileSecretKey,
  turnstileProof,
} from "../support/turnstile.mjs";
import {
  testLandingArt,
  testOAuthRedirectBrowser,
  testShellControlsBrowser,
  testSignInBrowser,
} from "./sign-in-browser.mjs";

const { testCards } = await import("./cards.mjs");
await testCards();

const state = await mkdtemp(join(tmpdir(), "hither-web-"));
const port = process.env.HITHER_WEB_PORT ?? String(await availablePort());
const origin = `http://localhost:${port}`;
const cli = "node_modules/wrangler/bin/wrangler.js";
const configPath = join(state, "wrangler.json");
const adminToken = randomBytes(32).toString("hex");
let server;

const wrangler = (...args) =>
  execFileSync(
    process.execPath,
    [
      cli,
      "--config",
      "tests/support/wrangler.jsonc",
      ...args,
      "--local",
      "--persist-to",
      state,
    ],
    { encoding: "utf-8", env: { ...process.env, CI: "true" }, stdio: "pipe" }
  );
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
async function sql(command) {
  const path = join(state, "seed.sql");
  await writeFile(path, command);
  return wrangler("d1", "execute", "DB", "--file", path, "--json");
}
try {
  const config = parse(await readFile("wrangler.jsonc", "utf-8"), undefined, {
    allowTrailingComma: true,
  });
  const entry = resolve("tests/support/web-worker.mjs");
  config.main = entry;
  delete config.$schema;
  delete config.env;
  config.d1_databases[0].migrations_dir = resolve("migrations");
  config.vars = {
    ADMIN_TOKEN: adminToken,
    SETUP_EMAIL_FROM: "Hither <connect@device.hither.dev>",
    EMAIL_FROM: "Hither <sign-in@hither.dev>",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: origin,
    GOOGLE_CLIENT_ID: "local-google-client",
    GOOGLE_CLIENT_SECRET: "local-google-secret",
    TURNSTILE_SITE_KEY: turnstileSiteKey,
    TURNSTILE_SECRET_KEY: turnstileSecretKey,
  };
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  wrangler("d1", "migrations", "apply", "DB");
  server = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "dev", "--port", port, "--strictPort"],
    {
      env: {
        ...process.env,
        HITHER_WEB_STATE: state,
        HITHER_WEB_CONFIG: configPath,
        HITHER_WEB_TEST_ENTRY: entry,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  server.stdout.on("data", (value) => process.stdout.write(value));
  server.stderr.on("data", (value) => process.stderr.write(value));
  // Wait for HTTP, not Vite's console banner, which CI prints with colour codes.
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${origin}/health`)).ok) {
        break;
      }
    } catch {
      /* Wait for local startup. */
    }
    if (server.exitCode !== null || Date.now() > deadline) {
      throw new Error("Web server did not start");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const rendering = join(state, "mac-render.mjs");
  await bundleTest(
    {
      ...virtualEntry(
        `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { architectureHint, macInstaller } from './web/lib/mac-release';
    import { watchHandoff } from './web/lib/open-hither';
    import { InstallHelper } from './web/components/install-helper';
    import { RequesterName } from './web/components/requester-name';
    export const requester = (name) => renderToStaticMarkup(React.createElement(RequesterName,{name}));
    export { architectureHint, macInstaller, watchHandoff };
    export const setup = (setupCode='C-ABCDEF123456') => renderToStaticMarkup(React.createElement(QueryClientProvider,{client:new QueryClient()},React.createElement(InstallHelper,{command:'curl fixture | bash',windowsCommand:'irm fixture',setupCode})));
  `,
        resolve(".")
      ),
      platform: "node",
      tsconfig: "web/tsconfig.json",
      transform: {
        define: { "import.meta.env": JSON.stringify({ DEV: false }) },
        jsx: { runtime: "automatic" },
      },
    },
    {
      file: rendering,
      format: "es",
      codeSplitting: false,
      banner:
        "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
    }
  );
  const { macInstaller, watchHandoff, architectureHint, setup, requester } =
    await import(rendering);
  const hostileName = "Agent\u202Eevil\u200Bname";
  assert.ok(
    requester(hostileName).includes("<bdi>Agent\\u202eevil\\u200bname</bdi>"),
    "Setup renders directional and zero-width characters visibly inside bdi"
  );
  assert.ok(
    !requester(hostileName).includes(hostileName),
    "Setup does not render the invisible characters"
  );
  console.log(
    "PASS: setup isolates requester names and displays invisible characters"
  );
  assert.ok(
    setup().includes('href="hither://connect?code=C-ABCDEF123456"'),
    "setup opens Hither with its code"
  );
  assert.ok(
    setup("E-123456ABCDEF").includes(
      'href="hither://connect?code=E-123456ABCDEF"'
    ),
    "account enrollment opens Hither with its E- code"
  );
  const mac = {
    version: "0.2.0",
    origin,
    targets: {
      "darwin-arm64": {
        file: "Hither-mac-arm64.zip",
        installer: "Hither-mac-arm64.dmg",
        size: 7,
        sha256: "a".repeat(64),
      },
      "darwin-x64": {
        file: "Hither-mac-x64.zip",
        size: 7,
        sha256: "b".repeat(64),
      },
    },
  };
  assert.equal(
    (await fetch(`${origin}/downloads/latest.json`)).status,
    404,
    "no release bucket means no published download"
  );
  assert.equal(macInstaller(null, "arm64"), null);
  assert.equal(
    macInstaller(mac, "arm64"),
    "/downloads/0.2.0/Hither-mac-arm64.dmg",
    "people download the disk image, not the update archive"
  );
  assert.equal(
    macInstaller(mac, "x64"),
    null,
    "a release without a disk image offers no download"
  );
  Object.assign(mac.targets["darwin-x64"], {
    installer: "Hither-mac-x64.dmg",
    version: "0.1.9",
  });
  assert.equal(
    macInstaller(mac, "x64"),
    "/downloads/0.1.9/Hither-mac-x64.dmg",
    "a Mac the latest release skipped gets the last one built for it"
  );
  // Real timers: the page waits 2.5 s for another app to take focus.
  const opened = new EventTarget();
  const untouched = new EventTarget();
  const missing = [];
  watchHandoff(opened, () => missing.push("opened"));
  watchHandoff(untouched, () => missing.push("untouched"));
  opened.dispatchEvent(new Event("blur"));
  await new Promise((done) => setTimeout(done, 2700));
  assert.deepEqual(
    missing,
    ["untouched"],
    "Hither counts as missing only when nothing took focus"
  );
  assert.equal(
    await architectureHint({ userAgent: "Macintosh; Intel Mac OS X Safari" }),
    null,
    "Safari Intel UA does not pick Intel hardware"
  );
  assert.equal(
    await architectureHint({
      userAgentData: {
        getHighEntropyValues: async () => ({ architecture: "arm" }),
      },
    }),
    "arm64"
  );
  assert.equal(
    await architectureHint({
      userAgentData: {
        getHighEntropyValues: async () => ({ architecture: "x86" }),
      },
    }),
    "x64"
  );
  console.log(
    "PASS: Open in Hither setup link, Mac download availability, disk images per processor, missing-app fallback, architecture hints and one entry for every platform"
  );
  const home = await fetch(origin);
  const html = await home.text();
  assert.equal(home.status, 200, html);
  const publicStyles = /href="([^"]*styles\.css[^"]*)"/.exec(html);
  assert.ok(publicStyles, "Setup must load the shared public stylesheet");
  const publicCSS = await fetch(
    new URL(publicStyles[1].replaceAll("&amp;", "&"), origin)
  );
  assert.equal(publicCSS.status, 200, await publicCSS.text());
  const markdown = await fetch(origin, {
    headers: { Accept: "text/markdown" },
  });
  assert.match(markdown.headers.get("content-type"), /text\/markdown/);
  assert.match(markdown.headers.get("vary"), /Accept/);
  assert.ok((await markdown.text()).length > 100);
  const htmlPreferred = await fetch(origin, {
    headers: { Accept: "text/html, text/markdown;q=0.5" },
  });
  assert.match(htmlPreferred.headers.get("content-type"), /text\/html/);
  const markdownDisabled = await fetch(origin, {
    headers: { Accept: "text/html, text/markdown;q=0" },
  });
  assert.match(markdownDisabled.headers.get("content-type"), /text\/html/);
  for (const path of [
    "/skill.md",
    "/skills/hither/SKILL.md",
    "/llms.txt",
    "/llms-full.txt",
    "/index.md",
    "/docs/getting-started.md",
    "/docs/how-it-works.md",
    "/docs/apps.md",
    "/docs/security.md",
    "/docs/operations.md",
    "/docs/browser-sessions.md",
    "/docs/troubleshooting.md",
    "/docs/skill-feedback.md",
    "/references/security.md",
    "/skills/hither/references/operations.md",
  ]) {
    const doc = await fetch(origin + path);
    assert.equal(doc.status, 200, path);
    const body = await doc.text();
    assert.ok(body.length > 100, path);
    assert.ok(!body.includes(adminToken), path);
    assert.ok(!body.includes("{{origin}}"), path);
    assert.equal((await fetch(origin + path, { method: "HEAD" })).status, 200);
    assert.equal((await fetch(origin + path, { method: "POST" })).status, 405);
  }
  const negotiated = await fetch(`${origin}/docs/apps`, {
    headers: { Accept: "text/markdown" },
  });
  assert.match(negotiated.headers.get("Content-Type"), /text\/markdown/);
  assert.match(await negotiated.text(), /codex mcp add/);
  assert.match(negotiated.headers.get("Cache-Control"), /public/);
  await assertMcpInstallHandoffs();
  const appsGuide = await (await fetch(`${origin}/docs/apps.md`)).text();
  assert.match(appsGuide, /Use Hither to connect my machine/);
  for (const app of ["vscode-copilot", "generic-mcp"]) {
    assert.ok(
      appsGuide.includes(`{#${app}}`),
      `Old app links need the #${app} section`
    );
  }
  await assertMovedGuides();
  const full = await (await fetch(`${origin}/llms-full.txt`)).text();
  assert.match(full, /## Grok/);
  assert.doesNotMatch(full, /PR #/);
  assert.match(full, /# Approve and stop access/);
  const manifest = await (await fetch(`${origin}/agent.json`)).json();
  assert.equal(manifest.mcp.url, `${origin}/mcp`);
  assert.equal(manifest.onboarding.selfServiceRequests, true);
  assert.equal(manifest.onboarding.oauth, true);
  assert.equal(manifest.onboarding.requestEndpoint, undefined);
  assert.ok(manifest.capabilities.includes("desktop"));
  await assertDiscoverable();
  // MCP clients start from the resource and follow its authorization server.
  const oauthResource = await fetch(
    `${origin}/.well-known/oauth-protected-resource/mcp`
  );
  const resource = await oauthResource.json();
  assert.equal(resource.resource, `${origin}/mcp`);
  assert.deepEqual(resource.authorization_servers, [`${origin}/api/auth`]);
  const oauthDiscovery = await fetch(
    `${origin}/.well-known/oauth-authorization-server/api/auth`
  );
  assert.equal(oauthDiscovery.status, 200);
  const metadata = await oauthDiscovery.json();
  assert.equal(metadata.issuer, `${origin}/api/auth`);
  assert.equal(
    metadata.authorization_endpoint,
    `${origin}/api/auth/oauth2/authorize`
  );
  for (const [name, scoped, document] of [
    ["oauth-protected-resource", "/mcp", resource],
    ["oauth-authorization-server", "/api/auth", metadata],
  ]) {
    const alias = await fetch(`${origin}/.well-known/${name}`);
    assert.equal(alias.status, 200);
    assert.equal(alias.url, `${origin}/.well-known/${name}${scoped}`);
    assert.deepEqual(await alias.json(), document);
  }
  const authPage = await fetch(`${origin}/auth?connect=oauth`);
  assert.equal(authPage.status, 200);
  const authHTML = await authPage.text();
  assert.doesNotMatch(authHTML, /name="agent_token"/);
  assert.equal(authPage.headers.get("cache-control"), "no-store");
  const oauthConsent = await fetch(`${origin}/oauth/authorize`);
  assert.equal(oauthConsent.status, 400, "OAuth routes must reach the backend");

  assert.equal((await fetch(`${origin}/docs/constructor.md`)).status, 404);
  assert.equal((await fetch(`${origin}/docs`)).status, 200);
  const setupPage = await fetch(`${origin}/setup`);
  assert.equal(setupPage.status, 200, await setupPage.text());
  assert.equal((await fetch(`${origin}/?design=1`)).status, 200);
  await testLandingArt({ origin, state });
  assert.equal(home.headers.get("cache-control"), "no-store");
  assert.match(
    home.headers.get("content-security-policy"),
    /frame-ancestors 'none'/
  );
  assert.ok(
    !html.includes(adminToken),
    "Builder/admin credentials must not enter HTML"
  );
  for (const match of html.matchAll(
    /href="([^" ]+(?:styles\.css[^" ]*|dev-client-entry))"/g
  )) {
    const asset = await fetch(
      new URL(match[1].replaceAll("&amp;", "&"), origin)
    );
    assert.equal(asset.status, 200, `Missing client asset: ${match[1]}`);
    assert.match(
      asset.headers.get("content-type"),
      /(?:css|javascript)/,
      `Incorrect client asset MIME: ${match[1]}`
    );
  }

  const guideModule = await fetch(
    `${origin}/skills/hither/references/operations.md?import&raw`
  );
  assert.equal(guideModule.status, 200);
  assert.match(guideModule.headers.get("content-type"), /javascript/);
  assert.match(await guideModule.text(), /^export default /);

  const email = "preview@example.test";
  const otp = "834921";
  const now = Date.now();
  const value = `${createHash("sha256").update(otp).digest("base64url")}:0`;
  await sql(
    `INSERT INTO auth_verification(id,identifier,value,expiresAt,createdAt,updatedAt) VALUES ('web-test-otp', 'sign-in-otp-${email}', '${value}', ${quote(new Date(now + 300_000).toISOString())}, ${quote(new Date(now).toISOString())}, ${quote(new Date(now).toISOString())});`
  );
  const login = await fetch(`${origin}/api/auth/sign-in/email-otp`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email, otp }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  assert.equal(login.headers.get("cache-control"), "no-store");
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const { user } = await login.json();
  assert.ok(user.emailVerified);
  await testOAuthRedirectBrowser({ origin, state, cookie });

  for (const headers of [
    { Origin: origin },
    {
      Origin: origin,
      Authorization: `Bearer ${randomBytes(32).toString("hex")}`,
    },
  ]) {
    const unsignedClaim = await fetch(`${origin}/api/console/claim-guest`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "synthetic-setup-key",
      }),
    });
    assert.equal(
      unsignedClaim.status,
      401,
      `unsigned claim ${JSON.stringify(Object.keys(headers))}: ${await unsignedClaim.text()}`
    );
  }
  const signedClaim = await fetch(`${origin}/api/console/claim-guest`, {
    method: "POST",
    headers: {
      Origin: origin,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      key: "synthetic-setup-key",
    }),
  });
  assert.equal(signedClaim.status, 404);
  const crossOriginClaim = await fetch(`${origin}/api/console/claim-guest`, {
    method: "POST",
    headers: {
      Origin: "https://foreign.test",
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      key: "synthetic-setup-key",
    }),
  });
  assert.equal(crossOriginClaim.status, 403);

  for (const path of [
    "/api/auth/oauth2/create-client",
    "/api/auth/admin/oauth2/resources",
  ]) {
    const management = await fetch(`${origin}${path}`, {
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
        identifier: `${origin}/unapproved-resource`,
      }),
    });
    assert.equal(
      management.status,
      404,
      "The web auth catch-all cannot expose provider management APIs to signed-in accounts"
    );
  }

  // Start real Better Auth requests, then exercise the real session adapter.
  const oauthVerifier = randomBytes(32).toString("base64url");
  const oauthChallenge = createHash("sha256")
    .update(oauthVerifier)
    .digest("base64url");
  const oauthCallback = "https://claude.ai/api/mcp/auth_callback";
  const oauthClient = (
    await (
      await fetch(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Claude",
          redirect_uris: [oauthCallback],
        }),
      })
    ).json()
  ).client_id;
  const oauthStart = await fetch(
    `${origin}/api/auth/oauth2/authorize?${new URLSearchParams({
      client_id: oauthClient,
      redirect_uri: oauthCallback,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: oauthChallenge,
      state: "web-oauth-state",
      resource: `${origin}/mcp`,
    })}`,
    { redirect: "manual", headers: { Cookie: cookie } }
  );
  assert.equal(oauthStart.status, 302, await oauthStart.clone().text());
  const oauthRequest = new URL(
    oauthStart.headers.get("Location"),
    origin
  ).search.slice(1);
  const oauthCookie = `hither_oauth=${oauthRequest}`;
  const oauthResume = `${origin}/oauth/authorize?${oauthRequest}`;
  const missingBrowserState = await fetch(`${origin}/oauth/authorize`, {
    headers: { Cookie: cookie, Accept: "text/html" },
  });
  assert.equal(missingBrowserState.status, 400);
  assert.match(missingBrowserState.headers.get("Content-Type"), /text\/html/);
  const missingBrowserHTML = await missingBrowserState.text();
  assert.match(missingBrowserHTML, /browser_session_missing/);
  assert.ok(!missingBrowserHTML.includes(oauthRequest));
  const afterSignIn = await fetch(`${origin}/oauth/authorize/resume`, {
    redirect: "manual",
    headers: { Cookie: `${cookie}; ${oauthCookie}` },
  });
  assert.equal(afterSignIn.status, 303);
  assert.equal(
    afterSignIn.headers.get("Location"),
    `/oauth/authorize?${oauthRequest}`,
    "The original browser cookie resumes consent after sign-in"
  );
  const signedInOAuth = await fetch(oauthResume, {
    headers: { Cookie: `${cookie}; ${oauthCookie}` },
  });
  assert.equal(signedInOAuth.headers.get("Referrer-Policy"), "same-origin");
  assert.match(
    signedInOAuth.headers.get("Content-Security-Policy"),
    /form-action 'self';/
  );
  const oauthHTML = await signedInOAuth.text();
  assert.match(oauthHTML, /preview@example.test/);
  assert.doesNotMatch(oauthHTML, /name="agent_token"|name="device_id"/);
  assert.ok(
    !signedInOAuth.headers
      .get("Content-Security-Policy")
      .includes("challenges.cloudflare.com"),
    "Signed-in consent needs no remote challenge resources"
  );
  const registered = await fetch(`${origin}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Anonymous <script>bad()</script>",
      redirect_uris: ["http://127.0.0.1:12345/callback"],
    }),
  });
  const publicClient = (await registered.json()).client_id;
  const publicVerifier = randomBytes(32).toString("base64url");
  const publicQuery = new URLSearchParams({
    client_id: publicClient,
    redirect_uri: "http://127.0.0.1:12345/callback",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(publicVerifier)
      .digest("base64url"),
    resource: `${origin}/mcp`,
  });
  const publicStart = await fetch(
    `${origin}/api/auth/oauth2/authorize?${publicQuery}`,
    { redirect: "manual" }
  );
  assert.equal(publicStart.status, 302, await publicStart.clone().text());
  const publicPage = await fetch(
    new URL(publicStart.headers.get("Location"), origin),
    { redirect: "manual" }
  );
  assert.equal(
    publicPage.status,
    200,
    "Unsigned OAuth renders a choice instead of forcing sign-in"
  );
  const publicHTML = await publicPage.text();
  const requestId = /name="request_id" value="([^"]+)"/
    .exec(publicHTML)[1]
    .replaceAll("&amp;", "&");
  const nonce = /script nonce="([a-f0-9]+)"/.exec(publicHTML)[1];
  const policy = publicPage.headers.get("Content-Security-Policy");
  assert.ok(
    policy.includes(
      `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`
    )
  );
  assert.ok(policy.includes("frame-src https://challenges.cloudflare.com"));
  assert.ok(policy.includes("form-action 'self';"));
  assert.equal(publicPage.headers.get("Referrer-Policy"), "same-origin");
  assert.equal(publicPage.headers.get("Cache-Control"), "no-store");
  assert.match(
    publicPage.headers.get("Set-Cookie"),
    /HttpOnly; Secure; SameSite=Lax/
  );
  assert.ok(
    !publicHTML.includes("<script>bad()</script>"),
    "Client labels are escaped as data"
  );
  assert.deepEqual(
    [...publicHTML.matchAll(/<script [^>]*>/g)]
      .map(([tag]) => tag.replace(/nonce="[a-f0-9]+"/, "nonce"))
      // React may hoist the async Turnstile script, so order isn't fixed.
      .toSorted(),
    [
      '<script nonce src="https://challenges.cloudflare.com/turnstile/v0/api.js" async="" defer="">',
      "<script nonce>",
    ],
    "Consent loads only the nonce-protected approve-delay script and Turnstile"
  );
  await testSignInBrowser({
    consentUrl: publicPage.url,
    origin,
    state,
    adminToken,
  });
  const anonymousHeaders = {
    Origin: origin,
    Cookie: `hither_oauth=${requestId}`,
  };
  const missingChallenge = await fetch(`${origin}/oauth/authorize`, {
    method: "POST",
    headers: anonymousHeaders,
    body: new URLSearchParams({ request_id: requestId, decision: "anonymous" }),
  });
  assert.equal(missingChallenge.status, 403);
  const failedPolicy = missingChallenge.headers.get("Content-Security-Policy");
  assert.ok(
    !failedPolicy.includes("challenges.cloudflare.com"),
    "Browser errors have no remote-asset exception"
  );
  assert.ok(
    !(await missingChallenge.text()).includes(requestId),
    "Errors do not expose request capabilities"
  );
  const publicApproved = await fetch(`${origin}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: anonymousHeaders,
    body: new URLSearchParams({
      request_id: requestId,
      decision: "anonymous",
      "cf-turnstile-response": turnstileProof(requestId),
    }),
  });
  const publicReturn = await oauthReturn(publicApproved);
  const publicTokens = await fetch(`${origin}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: publicClient,
      redirect_uri: "http://127.0.0.1:12345/callback",
      resource: `${origin}/mcp`,
      code_verifier: publicVerifier,
      code: new URL(publicReturn).searchParams.get("code"),
    }),
  });
  assert.equal(publicTokens.status, 200);
  const publicCredential = await publicTokens.json();
  assert.match(publicCredential.access_token, /^hither_at_/);
  assert.match(publicCredential.refresh_token, /^hither_rt_/);
  const publicDevices = await fetch(`${origin}/api/devices`, {
    headers: { Authorization: `Bearer ${publicCredential.access_token}` },
  });
  assert.deepEqual(await publicDevices.json(), { devices: [] });
  const claimPage = await fetch(`${origin}/claim`);
  assert.equal(claimPage.status, 200);
  assert.ok(
    !claimPage.headers
      .get("Content-Security-Policy")
      .includes("challenges.cloudflare.com"),
    "The Turnstile exception is limited to consent"
  );
  const claimHTML = await claimPage.text();
  const claimScripts = [
    ...claimHTML.matchAll(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/g),
  ];
  assert.equal(
    claimScripts.length,
    1,
    "Claim runs only the nonce-protected claim script"
  );
  for (const [, source] of claimScripts) {
    assert.doesNotThrow(
      () => new Script(source),
      "Each rendered nonce script remains executable JavaScript"
    );
  }
  assert.ok(!claimHTML.includes("challenges.cloudflare.com"));
  const unsignedConfirm = await fetch(`${origin}/api/agent-claims/confirm`, {
    method: "POST",
    headers: { Origin: origin },
    body: JSON.stringify({ key: "untrusted" }),
  });
  assert.equal(
    unsignedConfirm.status,
    401,
    "Claim confirmation requires the signed-in session"
  );
  const crossClaim = await fetch(`${origin}/api/agent-claims/confirm`, {
    method: "POST",
    headers: { Origin: "https://attacker.test", Cookie: cookie },
    body: JSON.stringify({ key: "untrusted" }),
  });
  assert.equal(crossClaim.status, 403);
  const oauthApproved = await fetch(`${origin}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin, Cookie: `${cookie}; ${oauthCookie}` },
    body: new URLSearchParams({ request_id: oauthRequest, decision: "allow" }),
  });
  const oauthCode = new URL(await oauthReturn(oauthApproved)).searchParams.get(
    "code"
  );
  const oauthExchanged = await fetch(`${origin}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: oauthCode,
      client_id: oauthClient,
      redirect_uri: oauthCallback,
      resource: `${origin}/mcp`,
      code_verifier: oauthVerifier,
    }),
  });
  assert.equal(oauthExchanged.status, 200, await oauthExchanged.clone().text());
  const oauthCredential = await oauthExchanged.json();
  const setupTool = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${oauthCredential.access_token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "devices", arguments: { action: "connect" } },
    }),
  });
  assert.equal(setupTool.status, 200, await setupTool.clone().text());
  const setupResult = (await setupTool.json()).result;
  assert.ok(!setupResult.isError, JSON.stringify(setupResult));
  const accountSetup = JSON.parse(setupResult.content[0].text);
  assert.ok(accountSetup.setupUrl.startsWith(`${origin}/setup#key=`));
  const accountHumanKey = new URLSearchParams(
    new URL(accountSetup.setupUrl).hash.slice(1)
  ).get("key");
  const accountViewResponse = await fetch(`${origin}/api/connect/view`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accountHumanKey}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(accountViewResponse.status, 200);
  const accountRequestView = await accountViewResponse.json();
  assert.equal(accountRequestView.temporary, false);
  assert.equal(accountRequestView.accessExpiresAt, null);
  assert.equal(
    accountRequestView.installCommand,
    `curl -fsSL '${origin}/install.sh' | bash -s -- ${accountRequestView.code}`
  );
  assert.equal(accountRequestView.permissions.terminal, "sandboxed");
  await testShellControlsBrowser({
    origin,
    setupUrl: accountSetup.setupUrl,
    setupCode: accountRequestView.setupCode,
    state,
  });
  for (const name of ["install.sh", "install.ps1"]) {
    const response = await fetch(`${origin}/${name}`);
    assert.equal(response.status, 200, "web routes serve the installer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const script = await response.text();
    assert.ok(
      script.includes(`'${origin}'`),
      "installer matches the setup command origin"
    );
    assert.ok(
      !script.includes("__HITHER_INSTALL_ORIGIN__"),
      "web installer has its origin filled in"
    );
  }

  for (const path of [
    "/auth",
    "/auth?connect=oauth",
    "/dashboard",
    "/connect",
    "/connect?portal=synthetic-invitation-key",
  ]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, `${path}: ${await response.text()}`);
  }
  // A tap before the page's script loads must not submit the form natively,
  // which would put the email and password in the URL and reload the page.
  const signedOut = await (await fetch(`${origin}/dashboard`)).text();
  const signInForm = /<form[^>]*>[\s\S]*?<\/form>/.exec(signedOut)?.[0] ?? "";
  assert.match(
    signInForm,
    /name="password"/,
    "signed-out dashboard renders sign-in"
  );
  assert.match(
    signInForm,
    /<form[^>]*method="post"/,
    "server-rendered sign-in form never submits credentials in a URL"
  );
  assert.match(
    signInForm,
    /<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/,
    "Sign in stays disabled until the page is interactive"
  );
  // Pairing codes are hex, so some read as numbers ("123456", "12E4") and
  // one as Infinity ("1E999"). Search params must reach the route as text.
  for (const code of ["123456", "12E4", "1E999", "true"]) {
    const response = await fetch(`${origin}/connect?code=${code}`);
    const page = await response.text();
    assert.equal(response.status, 200, `numeric-looking code ${code}`);
    assert.doesNotMatch(page, /invalid_type/, `code ${code} parsed as text`);
  }
  const accountPairing = accountRequestView;
  const accountCommand = await fetch(
    `${origin}/connect?code=${accountPairing.code}`,
    { headers: { Cookie: cookie } }
  );
  const accountCommandPage = await accountCommand.text();
  assert.match(accountCommandPage, /new setup link/);
  assert.doesNotMatch(accountCommandPage, /HITHER_URL=/);
  const currentSetupPage = await fetch(`${origin}/setup`);
  assert.equal(currentSetupPage.status, 200);
  assert.doesNotMatch(
    await currentSetupPage.text(),
    /claim-guest|Keep this connection/
  );
  assert.equal(accountSetup.pollToken, undefined);
  const pendingStatus = await fetch(
    `${origin}/api/connections/${accountSetup.connectionId}`,
    { headers: { Authorization: `Bearer ${oauthCredential.access_token}` } }
  );
  assert.equal((await pendingStatus.json()).status, "pending");

  for (const path of ["/api/admin/apps", "/api/portal-links"]) {
    const removed = await fetch(`${origin}${path}`, { method: "POST" });
    assert.equal(removed.status, 404, await removed.text());
  }
  const activeConnections = JSON.parse(
    await sql(
      "SELECT COUNT(*) AS count FROM connections WHERE status='active';"
    )
  );
  assert.equal(
    activeConnections[0].results[0].count,
    0,
    "Sign-in and SSR must not approve computer connections"
  );
  const badOrigin = await fetch(`${origin}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: "https://attacker.example",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(badOrigin.status, 403);
  const mcp = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(mcp.status, 401, "A browser session must not authorize MCP");
  console.log(
    "PASS: real Start/Workers SSR, sign-in form that cannot submit credentials before it is interactive, Better Auth login on D1, security headers, consent identity, no browser-created grants, MCP credential separation, removed and query-string guide URLs redirect to path pages, docs search finds guide sections"
  );
  const consoleTest = spawn(
    process.execPath,
    ["tests/e2e/live-console-test.mjs"],
    {
      env: {
        ...process.env,
        HITHER_TEST_URL: origin,
        HITHER_TEST_EMAIL_CAPTURE_TOKEN: adminToken,
        HITHER_TEST_STATE: state,
      },
      stdio: "inherit",
    }
  );
  const [consoleCode] = await once(consoleTest, "exit");
  if (consoleCode !== 0) {
    throw new Error(`Console integration failed with exit ${consoleCode}`);
  }
  if (process.env.HITHER_KEEP_WEB_PREVIEW === "1") {
    const preview = {
      origin,
      accountSetupUrl: accountSetup.setupUrl,
      accountPairingUrl: `${origin}/connect?code=${accountPairing.code}`,
      cookie,
      state,
      accountId: user.id,
    };
    await writeFile(join(state, "preview.json"), JSON.stringify(preview), {
      mode: 0o600,
    });
    console.log(`LOCAL_PREVIEW_STATE=${state}`);
    await new Promise((resolve) => {
      process.once("SIGTERM", resolve);
      process.once("SIGINT", resolve);
    });
  }
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  await rm(state, { recursive: true, force: true });
}

async function oauthReturn(response) {
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Location"), null);
  const html = await response.text();
  const nonce = /<script nonce="([a-f0-9]+)"/.exec(html)[1];
  const policy = response.headers.get("Content-Security-Policy");
  assert.ok(policy.includes(`script-src 'nonce-${nonce}';`));
  assert.ok(policy.includes("form-action 'self';"));
  assert.match(
    html,
    /window.location.replace\(document.getElementById\("oauth-return"\).href\)/
  );
  return /<a id="oauth-return"[^>]*href="([^"]+)"/
    .exec(html)[1]
    .replaceAll("&amp;", "&");
}

/** Removed guides redirect to the page that absorbed them. */
async function assertMovedGuides() {
  const moved = [
    ["/docs/claude-code.md", "/docs/apps.md"],
    ["/references/pi.md", "/docs/apps.md"],
    ["/docs/approve-on-your-computer.md", "/docs/security.md"],
    ["/docs/claude-code", "/docs/apps#claude-code"],
    ["/docs?guide=generic-mcp", "/docs/apps#generic-mcp"],
    ["/docs?guide=approve-on-your-computer", "/docs/security"],
    ["/docs?guide=apps", "/docs/apps"],
  ];
  for (const [from, to] of moved) {
    const response = await fetch(origin + from, { redirect: "manual" });
    assert.equal(response.status, 301, `${from} must redirect permanently`);
    assert.equal(response.headers.get("location"), origin + to, from);
  }
  const followed = await fetch(`${origin}/docs/codex.md`);
  assert.match(await followed.text(), /codex mcp add/);
  const search = await (
    await fetch(`${origin}/docs-search?query=revok`)
  ).json();
  assert.ok(
    search.length > 0 && search.every((hit) => hit.url.startsWith("/docs")),
    "Docs search finds guide sections from a half-typed word"
  );
}

/** Search and agent discovery: crawl rules, sitemap, page metadata, MCP card. */
async function assertDiscoverable() {
  const robots = await fetch(`${origin}/robots.txt`);
  assert.equal(robots.status, 200, "robots.txt must exist");
  assert.match(robots.headers.get("content-type"), /text\/plain/);
  const rules = await robots.text();
  assert.ok(
    rules.includes(`Sitemap: ${origin}/sitemap.xml`),
    "robots.txt must name the sitemap"
  );
  for (const bot of [
    "GPTBot",
    "ClaudeBot",
    "OAI-SearchBot",
    "Claude-User",
    "ExaSearchBot",
  ]) {
    assert.match(rules, new RegExp(`^User-agent: ${bot}$`, "m"), bot);
  }
  assert.doesNotMatch(rules, /^Disallow: \/\s*$/m, "No crawler is blocked");

  const sitemap = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get("content-type"), /xml/);
  const locs = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => match[1]
  );
  assert.ok(locs.includes(`${origin}/`), "Sitemap must list the home page");
  assert.ok(locs.includes(`${origin}/docs/security`));
  assert.ok(locs.includes(`${origin}/docs`), "The first guide lives at /docs");
  for (const path of ["/privacy", "/terms", "/support"]) {
    assert.ok(
      locs.includes(`${origin}${path}`),
      `Public legal/support page must be in sitemap: ${path}`
    );
  }
  assert.ok(
    !locs.some((loc) =>
      /\/docs\/(?:claude|approve-on-your-computer)$/.test(loc)
    ),
    "The sitemap lists only live guides"
  );
  for (const loc of locs) {
    const page = await fetch(loc, { redirect: "manual" });
    assert.equal(
      page.status,
      200,
      `Sitemap URL must load without a redirect: ${loc}`
    );
    assert.equal(page.headers.get("x-robots-tag"), null, loc);
    const html = await page.text();
    assert.ok(
      html.includes(`<link rel="canonical" href="${loc}"/>`),
      `Sitemap URL must be its own canonical: ${loc}`
    );
  }

  const homepage = await fetch(origin);
  assert.match(
    homepage.headers.get("link"),
    /<\/\.well-known\/ai-catalog\.json>; rel="ai-catalog"; type="application\/json"/
  );
  const home = await homepage.text();
  assert.ok(
    home.includes(
      '<link rel="ai-catalog" type="application/json" href="/.well-known/ai-catalog.json"/>'
    )
  );
  for (const path of ["/privacy", "/terms", "/support"]) {
    assert.ok(home.includes(`href="${path}"`), `Footer must link ${path}`);
    const pageHtml = await (await fetch(`${origin}${path}`)).text();
    assert.ok(
      pageHtml.includes('href="mailto:support@hither.dev"'),
      `${path} must include support contact`
    );
  }
  const graph = JSON.parse(
    /<script type="application\/ld\+json">(.+?)<\/script>/.exec(home)[1]
  )["@graph"];
  const site = graph.find((node) => node["@type"] === "WebSite");
  assert.equal(site.name, "Hither", "Search should show the brand name");
  assert.equal(site.url, `${origin}/`);
  assert.match(home, /rel="alternate" type="text\/markdown" href="\/index.md"/);

  const docs = await fetch(`${origin}/docs/security`);
  assert.match(
    docs.headers.get("link"),
    /<\/docs\/security.md>; rel="alternate"/
  );
  const docsHTML = await docs.text();
  const titleOf = (html) => html.match(/<title>([^<]+)<\/title>/)[1];
  const appsHTML = await (await fetch(`${origin}/docs/apps`)).text();
  assert.match(
    appsHTML,
    /<h2[^>]*id="generic-mcp"/,
    "Old app slugs land on their section of the apps guide"
  );
  assert.notEqual(titleOf(docsHTML), titleOf(appsHTML), "Guide titles differ");
  assert.notEqual(titleOf(docsHTML), titleOf(home));
  assert.equal(
    (docsHTML.match(/<link rel="alternate" type="text\/markdown"/g) ?? [])
      .length,
    1,
    "Each page names only its own Markdown version"
  );
  const docsMarkdown = await fetch(`${origin}/docs/security.md`);
  assert.ok(
    docsMarkdown.headers
      .get("link")
      .includes(`<${origin}/docs/security>; rel="canonical"`),
    "Markdown guides point search engines at the HTML page"
  );

  for (const path of [
    "/auth",
    "/dashboard",
    "/setup",
    "/connect",
    "/Connect?portal=synthetic-invitation-key",
    "/SETUP",
  ]) {
    const page = await fetch(origin + path, { redirect: "manual" });
    assert.equal(page.headers.get("x-robots-tag"), "noindex", path);
  }

  const llms = await (await fetch(`${origin}/llms.txt`)).text();
  assert.match(llms, /^# Hither\n\n> /, "llms.txt opens with name and summary");
  const guideLinks = [...llms.matchAll(/\]\((http[^)]+\.md)\)/g)];
  assert.ok(guideLinks.length >= 9, "llms.txt lists every guide");
  for (const [, link] of guideLinks) {
    assert.equal((await fetch(link)).status, 200, link);
  }

  const catalog = await fetch(`${origin}/.well-known/ai-catalog.json`);
  assert.equal(catalog.status, 200);
  assert.equal(
    catalog.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.equal(catalog.headers.get("access-control-allow-origin"), "*");
  const { specVersion, host, entries } = await catalog.json();
  assert.equal(specVersion, "1.0");
  assert.equal(host.domain, new URL(origin).hostname);
  assert.equal(host.name, "Hither");
  assert.equal(host.displayName, "Hither");
  assert.equal(host.url, `${origin}/`);
  const [entry] = entries;
  assert.equal(entry.identifier, `urn:air:${host.domain}:mcp:hither`);
  assert.equal(entry.displayName, "Hither");
  assert.equal(entry.type, "application/mcp-server-card+json");
  assert.equal(entry.url, `${origin}/.well-known/mcp/server-card.json`);
  assert.ok(
    entry.representativeQueries.length >= 2 &&
      entry.representativeQueries.length <= 5
  );
  const defaultCard = await fetch(entry.url);
  assert.equal(
    defaultCard.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.ok(
    entry.representativeQueries.every(
      (query) => typeof query === "string" && query.trim()
    )
  );
  const card = await fetch(entry.url, {
    headers: { Accept: "application/mcp-server-card+json" },
  });
  assert.match(
    card.headers.get("content-type"),
    /application\/mcp-server-card\+json/
  );
  assert.equal(card.headers.get("access-control-allow-origin"), "*");
  const preflight = await fetch(entry.url, {
    method: "OPTIONS",
    headers: {
      Origin: "https://client.example",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "if-none-match",
    },
  });
  assert.equal(preflight.status, 204, "Browser clients can preflight the card");
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(
    preflight.headers.get("access-control-allow-headers"),
    /If-None-Match/
  );
  const server = await card.json();
  assert.deepEqual(await defaultCard.json(), server);
  assert.deepEqual(server.serverInfo, {
    name: "hither",
    title: "Hither",
    version: server.version,
  });
  assert.deepEqual(server.transport, {
    type: "streamable-http",
    endpoint: "/mcp",
  });
  assert.ok(
    server.remotes[0].supportedProtocolVersions.includes(server.protocolVersion)
  );
  assert.ok(server.capabilities.tools && server.capabilities.resources);
  assert.equal(server.remotes[0].url, `${origin}/mcp`);
  assert.equal(server.remotes[0].type, "streamable-http");
  assert.equal(server.name, "dev.hither/hither");
  assert.equal(server.title, "Hither");
  assert.ok(
    server.description.length <= 100,
    "The Server Card schema limits description to 100 characters"
  );
  const registryEntry = JSON.parse(await readFile("server.json", "utf-8"));
  assert.equal(
    registryEntry.version,
    server.version,
    "Bump server.json with mcpServerInfo, then republish to the MCP Registry"
  );
  assert.deepEqual(
    await (await fetch(`${origin}/mcp/server-card`)).json(),
    server
  );

  const index = await fetch(`${origin}/.well-known/agent-skills/index.json`);
  assert.equal(index.status, 200);
  assert.equal(
    index.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.equal(index.headers.get("access-control-allow-origin"), "*");
  const {
    $schema,
    skills: [skill],
  } = await index.json();
  assert.equal(
    $schema,
    "https://schemas.agentskills.io/discovery/0.2.0/schema.json"
  );
  assert.equal(skill.name, "hither");
  assert.equal(skill.type, "skill-md");
  assert.equal(skill.url, `${origin}/skill.md`);
  const artifact = await fetch(skill.url);
  assert.equal(artifact.status, 200);
  const bytes = await artifact.bytes();
  assert.ok(
    new TextDecoder()
      .decode(bytes)
      .includes(`description: ${skill.description}\n`)
  );
  assert.equal(
    skill.digest,
    `sha256:${createHash("sha256").update(bytes).digest("hex")}`
  );

  const favicon = await fetch(`${origin}/favicon.ico`, { redirect: "manual" });
  assert.equal(favicon.status, 301);
  assert.equal(favicon.headers.get("location"), `${origin}/brand/favicon.png`);
  const icon = await fetch(new URL(favicon.headers.get("location"), origin));
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type"), /image\/png/);
  console.log(
    "PASS: robots.txt allows search and AI crawlers, sitemap URLs load as their own canonical, private pages are noindex, guides have distinct titles and Markdown canonicals, llms.txt links resolve, MCP server card is discoverable"
  );
}

async function assertMcpInstallHandoffs() {
  async function page(path) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    return (await response.text())
      .replaceAll("&amp;", "&")
      .replaceAll("&quot;", '"');
  }

  function href(html, prefix) {
    const matches = [...html.matchAll(/href="([^"]+)"/g)];
    const target = matches.find(([, value]) => value.startsWith(prefix))?.[1];
    assert.ok(target, `The page needs a direct install link to ${prefix}`);
    return new URL(target);
  }

  const landing = await page("/");
  assert.ok(
    landing.includes('aria-label="Choose your AI app"'),
    "The landing page must offer the AI app picker"
  );
  const connect = await page("/connect-ai");
  const url = `${origin}/mcp`;
  const claude = href(connect, "https://claude.ai/customize/connectors?");
  assert.equal(claude.searchParams.get("connectorUrl"), url);
  assert.equal(claude.searchParams.get("connectorName"), "Hither");
  const appPage = async (app) =>
    await page(`/connect-ai?app=${encodeURIComponent(app)}`);
  const poke = href(
    await appPage("Poke"),
    "https://poke.com/integrations/new?"
  );
  assert.equal(poke.searchParams.get("url"), url);
  assert.equal(poke.searchParams.get("name"), "Hither");
  const grokBot = await appPage("Grok Bot");
  const grok = href(grokBot, "grokbot://app/v1/prompt?");
  assert.equal(
    grok.searchParams.get("text"),
    `Add the MCP server ${url} and connect it.`
  );
  href(grokBot, "https://x.ai/bot");
  href(await appPage("ChatGPT"), "https://chatgpt.com/plugins");
  href(await appPage("Muse"), "https://muse.ai/");
  href(await appPage("Instinct"), "https://app.instinct.com/");
  href(await appPage("Grok"), "https://grok.com/connectors");
  href(
    await appPage("Gemini"),
    "https://gemini.google.com/customize/connectors"
  );

  for (const [app, command] of [
    [
      "Claude Code",
      `claude mcp add --scope user --transport http hither ${url}`,
    ],
    [
      "A coding agent",
      `claude mcp add --scope user --transport http hither ${url}`,
    ],
    ["Codex", `codex mcp add hither --url ${url}`],
    [
      "Pi",
      `pi mcp add hither --url ${url} --exposure deferred && pi mcp login hither`,
    ],
    [
      "Hermes Agent",
      `hermes mcp add hither --url ${url} --auth oauth --connect-timeout 315`,
    ],
    ["OpenClaw", "openclaw mcp login hither"],
    ["Antigravity", `agy mcp add hither ${url}`],
    ["OpenCode", `opencode mcp add hither --url ${url} --global`],
  ]) {
    assert.ok(
      (await appPage(app)).includes(command),
      `${app} setup must include ${command}`
    );
  }
  assert.ok(
    (await appPage("Other")).includes(url),
    "Generic setup must show the MCP endpoint"
  );
  const cursor = href(await appPage("Cursor"), "cursor:");
  assert.equal(cursor.host, "anysphere.cursor-deeplink");
  assert.equal(cursor.pathname, "/mcp/install");
  assert.equal(cursor.searchParams.get("name"), "hither");
  const cursorConfig = Buffer.from(
    cursor.searchParams.get("config"),
    "base64"
  ).toString();
  assert.deepEqual(JSON.parse(cursorConfig), { url });
  const vscode = href(await appPage("VS Code"), "vscode:");
  assert.equal(vscode.pathname, "mcp/install");
  assert.deepEqual(JSON.parse(decodeURIComponent(vscode.search.slice(1))), {
    name: "hither",
    type: "http",
    url,
  });
  console.log(
    "PASS: landing and shareable app setup URLs hand off this deployment’s MCP endpoint, with app links, commands and manual setup"
  );
}
