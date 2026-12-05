import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  requestConnection,
  connectionState,
  waitForConnection,
  Hither,
} from "../../dist/sdk/index.js";
import { oauthAgent, waitForOutput } from "../support/live-agent.mjs";
import { bundleTest } from "../support/rolldown.mjs";

const url = process.env.HITHER_TEST_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
  throw new Error("local fixture only");
}
const state = await mkdtemp(join(tmpdir(), "hither-revoke-running-"));
const mode = process.env.HITHER_REVOKE_MODE ?? "terminal";
const env = { ...process.env, HITHER_STATE_DIR: state, HITHER_URL: url };
const helper = resolve("dist/public/hither-daemon.mjs");
let daemon;
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
async function run(args, executable = helper, approve = false) {
  const command = [process.execPath, executable, ...args].map(quote).join(" ");
  const child = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let answered = false;
  child.stdout.on("data", (data) => {
    output += data;
    if (approve && !answered && output.includes("[y/N]")) {
      answered = true;
      child.stdin.write("yes\n");
    }
  });
  const timeout = setTimeout(() => child.kill(), 15_000);
  const [code] = await once(child, "exit");
  clearTimeout(timeout);
  assert.equal(code, 0, output);
  if (approve) {
    assert.ok(answered, "Local approval prompt was answered");
  }
}
async function pairing(pending) {
  const key = new URLSearchParams(new URL(pending.setupUrl).hash.slice(1)).get(
    "key"
  );
  const response = await fetch(new URL("/api/connect/view", url), {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
  });
  assert.equal(response.status, 200);
  return (await response.json()).code;
}
try {
  let service = helper;
  if (mode === "link") {
    service = join(state, "mac-socket-fixture.mjs");
    await bundleTest(
      {
        input: ["src/helper/main.ts"],
        platform: "node",
        plugins: [
          {
            name: "consent-dialog-fixture",
            async load(id) {
              if (id.endsWith("src/helper/deep-link.ts")) {
                return {
                  code: (await readFile(id, "utf-8")).replace(
                    'process.platform !== "darwin"',
                    "false"
                  ),
                  moduleType: "ts",
                };
              }
              if (id.endsWith("src/helper/consent-dialog.ts")) {
                return {
                  code: "export async function ask(){return true}; export async function notify(){}; export async function enterCode(){return ''}; export function dialogAvailable(){return false}",
                  moduleType: "ts",
                };
              }
            },
          },
        ],
      },
      {
        format: "es",
        file: service,
        banner:
          "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
        codeSplitting: false,
      }
    );
  }
  const first = await requestConnection({
    url,
    token: (await oauthAgent(url, "", "revoke-running")).token,
    permissions: ["read"],
  });
  await run(["pair", await pairing(first)], helper, true);
  const old = JSON.parse(await readFile(join(state, "device.json"), "utf-8"));
  daemon = spawn(process.execPath, [service, "run"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForOutput(daemon, /Connected /);
  const rejected = waitForOutput(daemon, /connection_http_401/, 15_000);
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({ ...old, token: "invalid-fixture-token" })
  );
  await rejected;
  const restored = waitForOutput(daemon, /Connected /, 15_000);
  await writeFile(join(state, "device.json"), JSON.stringify(old));
  await restored;
  await run(["revoke"]);
  const fresh = await requestConnection({
    url,
    token: first.agentToken,
    permissions: ["read"],
  });
  const code = await pairing(fresh);
  if (mode === "link") {
    await run(["deep-link", `hither://connect?code=C-${code}`], service);
  } else {
    await run(["pair", code], helper, true);
  }
  const credential = await waitForConnection(fresh, { timeoutMs: 15_000 });
  const current = JSON.parse(
    await readFile(join(state, "device.json"), "utf-8")
  );
  assert.notEqual(current.deviceId, old.deviceId);
  assert.equal(credential.deviceId, current.deviceId);
  const result = await connectionState(fresh);
  assert.equal(result.status, "active");
  const rows = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        "--config",
        "tests/support/wrangler.jsonc",
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        process.env.HITHER_TEST_STATE,
        "--command",
        `SELECT c.status,d.removed_at FROM connections c JOIN devices d ON d.id=c.device_id WHERE c.id='${fresh.connectionId}'`,
        "--json",
      ],
      { encoding: "utf-8" }
    )
  );
  assert.deepEqual(rows[0].results, [{ status: "active", removed_at: null }]);
  // The helper may still be in reconnect backoff from the earlier 401s, so
  // wait for the broker to report it online rather than for log output.
  const deadline = Date.now() + 30_000;
  let online = result.online;
  while (!online && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    online = (await connectionState(fresh)).online;
  }
  const file = `${state}-readable.txt`;
  await writeFile(file, "new connection");
  const client = new Hither({ url, token: first.agentToken });
  let initial;
  try {
    initial = await (await client.device(current.deviceId)).read(file);
  } catch (error) {
    initial = { error: error.code, status: error.status };
  }
  assert.equal(
    online,
    true,
    `A running service must connect the new device after ${mode} pairing; first call: ${JSON.stringify(initial)}`
  );
  assert.equal(initial.content, "new connection");
  console.log(
    `PASS: running helper reconnects after revoke and ${mode} pairing`
  );
} finally {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    daemon.kill();
    await once(daemon, "exit");
  }
  await rm(state, { recursive: true, force: true });
  await rm(`${state}-readable.txt`, { force: true });
}
