import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";

import {
  requestConnection,
  waitForConnection,
  connectionState,
  Hither,
} from "../../dist/sdk/index.js";
import { helperExecutable } from "../support/helper.mjs";
import { oauthAgent, waitForOutput } from "../support/live-agent.mjs";

const url = process.env.HITHER_TEST_URL ?? "http://127.0.0.1:8841";
const local = ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
if (!local) {
  throw new Error("Use the isolated local integration Worker.");
}
const directory = await mkdtemp(join(tmpdir(), "hither-guest-daemon-"));
// File tools never open the helper's state folder, so test files sit beside it.
const helperState = join(directory, "state");
await mkdir(helperState);
let daemon;
const mcp = new Client({ name: "feedback-test", version: "1" });
const post = async (path, key) =>
  fetch(new URL(path, url), {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
  });
try {
  const { token } = await oauthAgent(url, "", "Poke guest integration");
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  const help = async (args) =>
    await mcp.callTool({ name: "help", arguments: args });
  const skill = await help({ action: "guide" });
  assert.match(
    skill.content[0].text,
    /## Work on the machine/,
    "Read the main skill without a computer"
  );
  const topic = await help({ action: "guide", topic: "troubleshooting" });
  const resource = await mcp.readResource({
    uri: "hither://guides/troubleshooting",
  });
  assert.equal(
    topic.content[0].text,
    resource.contents[0].text,
    "Guide and resource serve the same Markdown"
  );
  const report = {
    action: "report",
    summary: "Problem with hither_at_synthetic-secret",
    details:
      "Unexpected failure at https://example.test/setup#key=synthetic-secret with hither_rt_synthetic-secret",
  };
  const replies = await Promise.all(
    Array.from({ length: 3 }, async () => await help(report))
  );
  const outcomes = replies.map((reply) => JSON.parse(reply.content[0].text));
  const filed = outcomes.filter((outcome) => outcome.status === "filed");
  assert.equal(
    filed.length,
    2,
    "Concurrent anonymous reports respect the daily cap"
  );
  assert.equal(
    new Set(filed.map(({ reference }) => reference)).size,
    2,
    "Each issue returns an opaque reference"
  );
  assert.ok(
    filed.every((outcome) => Object.keys(outcome).length === 2),
    "The response exposes no private GitHub URL"
  );
  assert.equal(
    outcomes.filter(({ error }) => error === "feedback_rate_limited").length,
    1
  );
  console.log(
    "PASS: anonymous MCP reads the skill and resources and files scrubbed, rate-limited private feedback"
  );
  const modern = new Client(
    { name: "skills-test", version: "1" },
    {
      supportedProtocolVersions: ["2026-07-28"],
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    }
  );
  try {
    await modern.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      })
    );
    const skills = new SkillsClient(modern);
    assert.ok(skills.supported, "MCP advertises the skills extension");
    const listing = await skills.list();
    assert.deepEqual(
      listing.skills.map((skill) => skill.frontmatter.name),
      ["hither"],
      "skills/list serves the packaged Hither skill"
    );
    assert.equal(listing.cacheScope, "public");
    const { skill } = await skills.get(listing.skills[0].uri);
    assert.equal(
      skill.resources.length,
      9,
      "skills/get lists SKILL.md and every reference"
    );
    const main = await skills.read(skill);
    const reference = await skills.read(skill, "references/troubleshooting.md");
    assert.ok(
      main.verified && reference.verified,
      "Skill files match their digests"
    );
    assert.match(main.body, /## Work on the machine/);
    assert.ok(
      !`${main.text}${reference.text}`.includes("{{origin}}") &&
        reference.text.includes(url),
      "Skill files name this deployment"
    );
  } finally {
    await modern.close();
  }
  console.log(
    "PASS: MCP 2026-07-28 skills/list, skills/get and verified skill file reads serve the packaged Hither skill"
  );

  const pending = await requestConnection({
    url,
    token,
    permissions: ["read", "terminal", "mcp"],
    durationSeconds: 3600,
  });
  assert.equal((await connectionState(pending)).status, "pending");
  assert.equal(pending.pollToken, undefined);
  const human = new URLSearchParams(
    new URL(pending.setupUrl).hash.slice(1)
  ).get("key");
  const view = await (await post("/api/connect/view", human)).json();
  assert.equal(
    view.permissions.mcp,
    false,
    "A temporary request drops MCP servers before the person sees it"
  );
  assert.equal(
    view.installCommand,
    `curl -fsSL '${url}/install.sh' | bash -s -- ${view.code}`
  );
  for (const name of ["install.sh", "install.ps1"]) {
    const response = await fetch(`${url}/${name}`, {
      headers: { "X-Forwarded-Host": "attacker.test" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const script = await response.text();
    assert.ok(
      script.includes(`'${url}'`),
      "installer uses the setup URL origin"
    );
    assert.ok(
      !script.includes("__HITHER_INSTALL_ORIGIN__"),
      "installer replaces its origin placeholder"
    );
    assert.ok(
      !script.includes("attacker.test"),
      "forwarded host cannot change installer origin"
    );
  }
  assert.equal(view.setupCode, `C-${view.code}`);
  const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const command = [helperExecutable, "pair", view.setupCode]
    .map(shellQuote)
    .join(" ");
  const pairing = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], {
    env: {
      ...process.env,
      HITHER_STATE_DIR: helperState,
      HITHER_URL: url,
      NO_COLOR: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let answered = false;
  let output = "";
  pairing.stdout.on("data", (data) => {
    output += data;
    if (!answered && output.includes("[y/N]")) {
      answered = true;
      pairing.stdin.write("yes\n");
    }
  });
  const timer = setTimeout(() => pairing.kill(), 15_000);
  const [pairCode] = await once(pairing, "exit");
  clearTimeout(timer);
  assert.equal(pairCode, 0, output);
  assert.ok(answered, "the real daemon must prompt for local approval");
  assert.match(output, /name given by the app, not verified/);
  for (const fact of [
    "Poke guest integration",
    "Files",
    "read",
    "Terminal",
    "sandboxed",
    "✗ Browser",
    "✗ MCP servers",
    "[y/N]",
  ]) {
    assert.ok(
      output.toLowerCase().includes(fact.toLowerCase()),
      `the real helper approval must disclose ${fact}`
    );
  }
  // The helper's runtime may ignore LANG (Bun formats en-US) while Node
  // follows it (en_IN puts the day first), so accept the expiry instant as
  // either runtime would show it, never just this test's own locale.
  const plain = (text) => text.replaceAll(/\s/gu, " ").toLowerCase();
  const expiry = new Date(view.accessExpiresAt);
  const shown = [undefined, "en-US", langLocale()].map((locale) =>
    plain(expiry.toLocaleString(locale))
  );
  assert.ok(
    shown.some((text) => plain(output).includes(text)),
    `the real helper approval must disclose its expiry, one of ${shown.join(" | ")}`
  );
  assert.ok(
    !output.includes("\u001B["),
    "NO_COLOR must suppress styling in the real helper prompt"
  );
  const config = JSON.parse(
    await readFile(join(helperState, "device.json"), "utf-8")
  );
  assert.equal(config.url, url);
  assert.equal((await connectionState(pending)).status, "active");
  daemon = spawn(helperExecutable, ["run"], {
    env: { ...process.env, HITHER_STATE_DIR: helperState },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForOutput(daemon, /Connected /);
  const granted = await waitForConnection(pending, { timeoutMs: 15_000 });
  const computer = await new Hither({ url, token: granted.token }).device(
    granted.deviceId
  );
  const path = join(directory, "receipt.txt");
  await writeFile(path, "September rent paid");
  assert.equal((await computer.read(path)).content, "September rent paid");
  assert.equal(
    (await computer.exec("printf guest-connected")).exitCode,
    0,
    "temporary Terminal executes in the sandbox"
  );
  daemon.kill();
  await once(daemon, "exit");
  daemon = null;
  assert.equal((await connectionState(pending)).status, "active");
  daemon = spawn(helperExecutable, ["run"], {
    env: { ...process.env, HITHER_STATE_DIR: helperState },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForOutput(daemon, /Connected /);
  const reconnected = await waitForConnection(pending, { timeoutMs: 15_000 });
  assert.equal(reconnected.token, granted.token);
  assert.equal((await computer.read(path)).content, "September rent paid");
  assert.equal((await post("/api/connect/cancel", human)).status, 200);
  await assert.rejects(
    async () => computer.read(path),
    (error) => error.code === "permission_required"
  );
  console.log(
    "PASS: short setup command and origin-filled installers, real signup-free setup, identity-first setup without exchange, temporary access dropping requested MCP servers, terminal local approval, daemon, SDK file/shell task, offline/reconnect with the same credential, and human revocation"
  );
} finally {
  await mcp.close();
  if (daemon && daemon.exitCode === null) {
    daemon.kill();
    await once(daemon, "exit");
  }
  await rm(directory, { recursive: true, force: true });
}

/** The locale LANG or LC_ALL names, as a BCP 47 tag, if any. */
function langLocale() {
  const name = (process.env.LC_ALL || process.env.LANG || "").split(".")[0];
  return /^[a-z]{2,3}_[A-Z]{2}$/.test(name) ? name.replace("_", "-") : "en-US";
}
