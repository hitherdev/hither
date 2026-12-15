import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { availablePort } from "../support/live-agent.mjs";
import { bundleTest, virtualEntry } from "../support/rolldown.mjs";
import { turnstileSiteKey, turnstileSecretKey } from "../support/turnstile.mjs";

// Each suite gets the Worker URL. Name suites as arguments to run only those;
// CI splits them between two machines. With no arguments, all run in order.
const suites = {
  sessions: "tests/e2e/live-session-journal-test.mjs",
  agent: "tests/e2e/live-agent-test.mjs",
  guest: "tests/e2e/live-guest-test.mjs",
  revoke: "tests/e2e/live-revoke-test.mjs",
  "revoke-link": "tests/e2e/live-revoke-test.mjs",
};
const selected =
  process.argv.length > 2 ? process.argv.slice(2) : Object.keys(suites);
const unknown = selected.filter((name) => !Object.hasOwn(suites, name));
if (unknown.length > 0) {
  console.error(
    `Unknown integration suite: ${unknown.join(", ")}. Choose from ${Object.keys(suites).join(", ")}.`
  );
  process.exit(1);
}
await assertLandingPreloads();
const state = await mkdtemp(join(tmpdir(), "hither-integration-"));
const cli = "node_modules/wrangler/bin/wrangler.js";
const port = process.env.HITHER_TEST_PORT ?? String(await availablePort());
const url = `http://127.0.0.1:${port}`;

async function assertLandingPreloads() {
  const dir = "dist/server/assets";
  const manifest = (await readdir(dir)).find((file) =>
    file.startsWith("_tanstack-start-manifest_")
  );
  assert.ok(manifest, "Build the web app before running integration tests");
  const { tsrStartManifest } = await import(pathToFileURL(join(dir, manifest)));
  const { routes } = tsrStartManifest();
  const preloads = new Set([
    ...routes.__root__.preloads,
    ...routes["/"].preloads,
  ]);
  const scripts = [...preloads].filter((path) => path.endsWith(".js"));
  assert.ok(
    scripts.length <= 5,
    `Homepage preloads ${scripts.length} scripts: ${scripts.join(", ")}`
  );
  assert.ok(scripts.some((path) => path.startsWith("/assets/vendor-")));
  for (const path of scripts) {
    const script = await readFile(`dist/client${path}`, "utf-8");
    assert.doesNotMatch(script, /ZodError|ZodString/, `No Zod in ${path}`);
  }
  for (const route of ["/docs/$guide", "/dashboard"]) {
    assert.ok(
      routes[route].preloads.some(
        (path) => path.endsWith(".js") && !preloads.has(path)
      )
    );
  }
}

let server;
try {
  // Source edits and concurrent builds must not reload a Worker with admitted
  // calls. Pin both the Worker code and assets for the entire run.
  const assets = join(state, "assets");
  await cp("dist/public", assets, { recursive: true });
  const worker = join(state, "worker.mjs");
  await bundleTest(
    {
      ...virtualEntry(
        `
        import "./tests/support/stub-turnstile.mjs";
        import "./tests/support/stub-feedback.mjs";
        export { default, DeviceConnection, AgentEvents } from "./src/server/worker.ts";
      `,
        process.cwd()
      ),
      platform: "node",
      external: ["cloudflare:workers"],
    },
    {
      format: "es",
      file: worker,
      codeSplitting: false,
    }
  );
  execFileSync(
    process.execPath,
    [
      cli,
      "--config",
      "tests/support/wrangler.jsonc",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--persist-to",
      state,
    ],
    { stdio: "pipe", env: { ...process.env, CI: "true" } }
  );
  server = spawn(
    process.execPath,
    [
      cli,
      "dev",
      worker,
      "--config",
      "tests/support/wrangler.jsonc",
      "--local",
      "--assets",
      assets,
      "--ip",
      "127.0.0.1",
      "--port",
      port,
      "--persist-to",
      state,
      "--var",
      "ADMIN_TOKEN:local-agent-test-admin",
      "--var",
      "FEEDBACK_GITHUB_TOKEN:fixture-feedback-token",
      "--var",
      `BETTER_AUTH_URL:${url}`,
      "--var",
      `BETTER_AUTH_SECRET:${randomBytes(32).toString("hex")}`,
      "--var",
      `TURNSTILE_SITE_KEY:${turnstileSiteKey}`,
      "--var",
      `TURNSTILE_SECRET_KEY:${turnstileSecretKey}`,
      "--var",
      "HITHER_MCP_WEBHOOK_ALLOWED_HOSTS:127.0.0.1,localhost",
      "--log-level",
      "warn",
    ],
    { stdio: "inherit" }
  );
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${url}/health`)).ok) {
        break;
      }
    } catch {
      /* Wait for local startup. */
    }
    if (server.exitCode !== null) {
      throw new Error("Wrangler exited before readiness");
    }
    if (Date.now() > deadline) {
      throw new Error("Wrangler did not become ready");
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const name of selected) {
    const suite = spawn(process.execPath, [suites[name]], {
      env: {
        ...process.env,
        HITHER_TEST_URL: url,
        HITHER_TEST_STATE: state,
        ...(name === "revoke-link" ? { HITHER_REVOKE_MODE: "link" } : {}),
      },
      stdio: "inherit",
    });
    const [code] = await once(suite, "exit");
    if (code !== 0) {
      throw new Error(`The ${name} integration suite failed with exit ${code}`);
    }
  }
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  await rm(state, { recursive: true, force: true });
}
