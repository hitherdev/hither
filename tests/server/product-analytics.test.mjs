import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { pseudonym } from "../../src/server/analytics/analytics.ts";
import { recordOperation } from "../../src/server/analytics/operations.ts";
import {
  agentKindLabel,
  browserEvent,
  clientLabel,
  platformLabel,
} from "../../src/shared/product-events.ts";
import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

const secret = "synthetic-oauth-secret-long-enough-for-testing";
const expected = (purpose, id) =>
  `${purpose}:${createHmac("sha256", secret).update(`hither-analytics/${purpose}\n${id}`).digest("hex")}`;

/** Captures PostHog requests and Analytics Engine rows for one fixture. */
function capture(env) {
  env.POSTHOG_PROJECT_TOKEN = "phc_synthetic";
  const requests = [];
  const points = [];
  env.ANALYTICS = { writeDataPoint: (point) => points.push(point) };
  const tasks = [];
  globalThis.__analyticsTasks = tasks;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://us.i.posthog.com/")) {
      return await realFetch(input, init);
    }
    requests.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return new Response(null, { status: 200 });
  };
  return {
    requests,
    points,
    /** Every captured event, single or batched, once all deferred work settles. */
    async events() {
      while (tasks.length > 0) {
        await Promise.all(tasks.splice(0));
      }
      return requests.flatMap(({ body }) =>
        (body.batch ?? [body]).map((row) => ({
          event: row.event,
          ...row.properties,
        }))
      );
    },
    restore() {
      globalThis.fetch = realFetch;
      delete globalThis.__analyticsTasks;
    },
  };
}

test("labels fold to fixed sets and pseudonyms are purpose-scoped", async () => {
  assert.equal(clientLabel("Claude Code"), "claude_code");
  assert.equal(clientLabel("claude-code"), "claude_code");
  assert.equal(clientLabel("Claude"), "claude");
  assert.equal(clientLabel("OpenAI Codex"), "codex");
  assert.equal(clientLabel("ChatGPT"), "chatgpt");
  assert.equal(clientLabel("Visual Studio Code"), "vscode");
  assert.equal(clientLabel("Grok Bot"), "grok_bot");
  assert.equal(clientLabel("Grok"), "grok");
  assert.equal(clientLabel("Muse"), "muse");
  assert.equal(clientLabel("Instinct"), "instinct");
  assert.equal(clientLabel("Pi"), "pi");
  assert.equal(clientLabel("OpenCode"), "opencode");
  assert.equal(clientLabel("Hermes Agent"), "hermes");
  assert.equal(clientLabel("alice@example.com's agent"), "other");
  assert.equal(clientLabel(null), "other");

  const points = [];
  const tasks = [];
  recordOperation(
    {
      BETTER_AUTH_SECRET: secret,
      ANALYTICS: { writeDataPoint: (point) => points.push(point) },
    },
    {
      agentId: "agent-1",
      recordType: "direct_call",
      operation: "mcp.call",
      outcome: "failed",
      error: "private_project_name",
      client: "claude",
      agentKind: "account",
      executionMode: "direct",
      durationMs: 12,
    },
    (promise) => tasks.push(promise)
  );
  await Promise.all(tasks);
  assert.equal(
    points[0].blobs[4],
    "other",
    "unknown lowercase helper errors never reach Analytics Engine verbatim"
  );
  assert.equal(platformLabel("darwin"), "darwin");
  assert.equal(platformLabel("freebsd"), "other");
  assert.equal(platformLabel(undefined), "other");
  assert.equal(agentKindLabel("anonymous_oauth"), "anonymous");

  const env = { BETTER_AUTH_SECRET: secret };
  const id = randomUUID();
  const connection = await pseudonym(env, "connection", id);
  const agent = await pseudonym(env, "agent", id);
  assert.equal(connection, expected("connection", id));
  assert.notEqual(
    connection.split(":")[1],
    agent.split(":")[1],
    "the same ID never yields the same pseudonym across purposes"
  );
  assert.ok(!connection.includes(id));
  assert.ok(agent.length <= 96, "fits an Analytics Engine index");

  assert.equal(
    browserEvent.safeParse({
      event: "setup_opened",
      connection,
      form_factor: "mobile",
      path: "/Users/me",
    }).success,
    false,
    "browser events carry no extra fields"
  );
  assert.equal(
    browserEvent.safeParse({
      event: "ai_app_selected",
      visitor: "visitor:not-a-uuid",
      app: "claude",
      surface: "landing",
      action: "open_link",
    }).success,
    false
  );
});

test("every declared event is emitted somewhere", async () => {
  const contract = await readFile("src/shared/product-events.ts", "utf-8");
  const declared = new Set(
    [
      ...contract.matchAll(/event: "([a-z_]+)"/g),
      ...contract.matchAll(/event: z\.literal\("([a-z_]+)"\)/g),
    ].map((match) => match[1])
  );
  assert.ok(declared.size >= 13, [...declared].join(", "));
  const sources = [];
  for (const root of ["src", "web"]) {
    for (const file of await readdir(root, { recursive: true })) {
      if (/\.tsx?$/.test(file) && !file.endsWith("product-events.ts")) {
        sources.push(await readFile(join(root, file), "utf-8"));
      }
    }
  }
  const browserSender = await readFile("web/lib/product-events.ts", "utf-8");
  const code = [...sources, browserSender].join("\n");
  for (const name of declared) {
    assert.match(
      code,
      new RegExp(`event: "${name}"`),
      `${name} is declared but nothing emits it`
    );
  }
});

test("the product-events endpoint validates, limits, and forwards nothing of the request", async () => {
  const fixture = await workerFixture();
  const captured = capture(fixture.env);
  try {
    const post = async (body, headers = {}) =>
      await fixture.fetch("https://fixture.test/api/product-events", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.7",
          Cookie: "session=secret-cookie",
          "User-Agent": "Synthetic Browser",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const visitor = `visitor:${randomUUID()}`;
    const selected = {
      event: "ai_app_selected",
      visitor,
      app: "chatgpt",
      surface: "connect_ai",
      action: "copy_mcp_url",
    };
    assert.equal((await post(selected)).status, 204);
    assert.equal(
      (await post({ ...selected, app: "Claude Desktop" })).status,
      400
    );
    assert.equal((await post({ event: "page_viewed", page: "/" })).status, 400);
    assert.equal(
      (await post(selected, { Origin: "https://elsewhere.test" })).status,
      403
    );
    const events = await captured.events();
    assert.deepEqual(events, [
      {
        event: "ai_app_selected",
        app: "chatgpt",
        surface: "connect_ai",
        action: "copy_mcp_url",
        distinct_id: visitor,
        $process_person_profile: false,
        $geoip_disable: true,
        $ip: null,
      },
    ]);
    const sent = JSON.stringify(captured.requests);
    for (const leaked of ["203.0.113.7", "secret-cookie", "Synthetic"]) {
      assert.ok(!sent.includes(leaked), `forwarded ${leaked}`);
    }
    let status = 204;
    for (let sentCount = 0; sentCount <= 60 && status === 204; sentCount++) {
      status = (await post(selected, { "CF-Connecting-IP": "198.51.100.1" }))
        .status;
    }
    assert.equal(status, 429, "one address is limited to 60 events a minute");
  } finally {
    captured.restore();
  }
});

test("the browser sender honors Do Not Track and the opt-out", async () => {
  const beacons = [];
  const storage = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const browser = {
    doNotTrack: null,
    sendBeacon: (...args) => beacons.push(args),
  };
  Object.defineProperty(globalThis, "navigator", {
    value: browser,
    configurable: true,
  });
  globalThis.window = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    matchMedia: () => ({ matches: true }),
  };
  try {
    const { reportAppSelected, reportSetupOpened } =
      await import("../../web/lib/product-events.ts");
    const selection = {
      app: "claude",
      surface: "landing",
      action: "open_link",
    };
    browser.doNotTrack = "1";
    reportAppSelected(selection);
    assert.equal(
      storage.has("hither-visitor-id"),
      false,
      "DNT does not persist a visitor ID"
    );
    browser.doNotTrack = null;
    storage.set("hither-analytics-opt-out", "true");
    reportAppSelected(selection);
    assert.equal(beacons.length, 0);
    assert.equal(
      storage.has("hither-visitor-id"),
      false,
      "opt-out does not persist a visitor ID"
    );
    storage.delete("hither-analytics-opt-out");
    reportAppSelected(selection);
    const connection = `connection:${"a".repeat(64)}`;
    reportSetupOpened(connection);
    reportSetupOpened(connection);
    assert.equal(beacons.length, 2, "setup_opened goes once per page load");
    const [url, blob] = beacons[1];
    assert.equal(url, "/api/product-events");
    assert.deepEqual(JSON.parse(await blob.text()), {
      event: "setup_opened",
      connection,
      form_factor: "mobile",
    });
  } finally {
    delete globalThis.window;
    Object.defineProperty(globalThis, "navigator", saved);
  }
});

test("a real lifecycle emits each milestone and operation row once", async () => {
  const fixture = await workerFixture();
  const { db, env } = fixture;
  const captured = capture(env);
  const delivered = [];
  env.DEVICES = {
    getByName: () => ({
      connected: async () => true,
      revokeSessions: async () => {},
      executeOperation: async (call) => {
        delivered.push(call.operation);
        return JSON.stringify({ id: call.id, ok: true, result: { ok: 1 } });
      },
    }),
  };
  const { api, account, connect } = agentFixture(fixture);
  try {
    const agent = await account("Claude Code");
    const cancelled = await connect(agent.token);
    const kept = await connect(agent.token, {
      permissions: ["read", "terminal"],
    });
    assert.equal(
      (await api("/api/connect/cancel", cancelled.human)).status,
      200
    );
    for (const attempt of [1, 2]) {
      const inspected = await api("/api/pairings/inspect", null, {
        code: kept.code,
        platform: "darwin",
      });
      assert.equal(inspected.status, 200, `inspect ${attempt}`);
    }
    const deviceToken = randomBytes(32).toString("hex");
    const registered = await api("/api/devices/register", null, {
      code: kept.code,
      name: "Synthetic Mac",
      deviceToken,
      platform: "darwin",
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const { deviceId } = registered.body;
    const invoke = async (operation, args) =>
      await api("/api/invoke", agent.token, {
        deviceId,
        operation,
        args,
        requestId: randomUUID(),
      });
    assert.equal(
      (await invoke("files.read", { path: "/Users/me/secret-plan.txt" }))
        .status,
      200
    );
    assert.equal(
      (await invoke("shell.exec", { command: "cat secret-token" })).status,
      200
    );
    const refused = await invoke("desktop.call", { name: "click" });
    assert.equal(refused.status, 403);
    assert.deepEqual(delivered, ["files.read", "shell.exec"]);
    const revoked = await api("/api/device/connections/revoke", deviceToken, {
      grantId: kept.connectionId,
    });
    assert.equal(revoked.status, 200);

    const events = await captured.events();
    const names = events
      .map(({ event }) => event)
      .toSorted((a, b) => a.localeCompare(b));
    assert.deepEqual(names, [
      "agent_active_day",
      "connection_activated",
      "connection_ended",
      "connection_ended",
      "connection_requested",
      "connection_requested",
      "first_work_completed",
      "oauth_consent_decided",
      "oauth_consent_viewed",
      "pairing_inspected",
    ]);
    const keptId = expected("connection", kept.connectionId);
    const cancelledId = expected("connection", cancelled.connectionId);
    const agentPseudonym = expected("agent", agent.agentId);
    const find = (event, distinct) =>
      events.filter(
        (row) => row.event === event && row.distinct_id === distinct
      );
    assert.equal(find("pairing_inspected", keptId).length, 1);
    assert.deepEqual(
      find("connection_ended", cancelledId).map(
        ({ reason, was_active, source }) => ({ reason, was_active, source })
      ),
      [{ reason: "cancelled", was_active: false, source: "setup_page" }]
    );
    assert.deepEqual(
      find("connection_ended", keptId).map(
        ({ reason, was_active, source }) => ({ reason, was_active, source })
      ),
      [{ reason: "revoked", was_active: true, source: "tray" }]
    );
    const [activated] = find("connection_activated", keptId);
    assert.equal(activated.is_new_device, true);
    assert.equal(activated.platform, "darwin");
    assert.equal(activated.client, "claude_code");
    assert.equal(activated.agent_kind, "account");
    assert.equal(activated.terminal_mode, "sandboxed");
    assert.equal(activated.narrowed, false);
    assert.equal(typeof activated.time_to_approve_sec, "number");
    const [requested] = find("connection_requested", keptId);
    assert.equal(requested.req_read, true);
    assert.equal(requested.req_write, false);
    const [first] = find("first_work_completed", agentPseudonym);
    assert.equal(first.capability, "files_read");
    assert.equal(first.execution_mode, "direct");
    assert.equal(find("agent_active_day", agentPseudonym).length, 1);
    const decided = events.find((row) => row.event === "oauth_consent_decided");
    assert.equal(decided.decision, "allow");
    assert.match(decided.distinct_id, /^oauth:[\da-f]{64}$/);

    assert.deepEqual(
      captured.points.map(({ indexes, blobs }) => [indexes[0], ...blobs]),
      [
        [
          agentPseudonym,
          "direct_call",
          "files.read",
          "files_read",
          "completed",
          "",
          "claude_code",
          "account",
          "direct",
        ],
        [
          agentPseudonym,
          "direct_call",
          "shell.exec",
          "terminal",
          "completed",
          "",
          "claude_code",
          "account",
          "direct",
        ],
        [
          agentPseudonym,
          "call_refused",
          "desktop.call",
          "desktop",
          "failed",
          "device_operation_not_allowed",
          "claude_code",
          "account",
          "direct",
        ],
      ]
    );

    const view = await api("/api/connect/view", kept.human);
    assert.equal(view.body.analyticsId, keptId);
    const opened = await fixture.fetch(
      "https://fixture.test/api/product-events",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "setup_opened",
          connection: view.body.analyticsId,
          form_factor: "desktop",
        }),
      }
    );
    assert.equal(opened.status, 204);
    const setupOpened = (await captured.events()).find(
      (row) => row.event === "setup_opened"
    );
    assert.equal(setupOpened.distinct_id, keptId);

    const sent = JSON.stringify([captured.requests, captured.points]);
    const email = db
      .prepare("SELECT email FROM auth_user WHERE id=?")
      .get(agent.accountId).email;
    for (const secretValue of [
      "secret-plan",
      "secret-token",
      "Synthetic Mac",
      "Claude Code",
      email,
      agent.agentId,
      agent.token,
      kept.connectionId,
      cancelled.connectionId,
      kept.code,
      deviceId,
    ]) {
      assert.ok(!sent.includes(secretValue), `sent ${secretValue}`);
    }
  } finally {
    captured.restore();
  }
});

test("jobs settle once and the expiry sweep sends one batch", async () => {
  const fixture = await workerFixture();
  const { db, env } = fixture;
  const captured = capture(env);
  env.DEVICES = { getByName: () => ({ connected: async () => false }) };
  try {
    const agentId = randomUUID();
    const deviceId = randomUUID();
    const grantId = randomUUID();
    db.prepare(
      "INSERT INTO agents(id,kind,name,created_at,expires_at) VALUES(?,'anonymous_oauth','Agent',0,?)"
    ).run(agentId, Date.now() + 86_400_000);
    db.prepare(
      "INSERT INTO devices(id,name,token_hash) VALUES(?,'fixture','hash')"
    ).run(deviceId);
    const permissions = JSON.stringify({
      read: "all",
      write: "all",
      terminal: "off",
      browser: false,
      desktop: false,
      mcp: false,
    });
    const insert = db.prepare(
      "INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,setup_expires_at,access_expires_at,requested_permissions,permissions) VALUES(?,?,?,?,0,?,?,?,?,?)"
    );
    const past = Date.now() - 1000;
    insert.run(
      grantId,
      agentId,
      deviceId,
      "active",
      0,
      null,
      past,
      permissions,
      permissions
    );
    insert.run(
      randomUUID(),
      agentId,
      null,
      "pending",
      null,
      past,
      past,
      permissions,
      permissions
    );

    const broker = env.DEVICES.getByName(deviceId);
    const jobId = `${deviceId}.${randomUUID()}`;
    await broker.queueJob({
      id: jobId,
      agentId,
      grantId,
      operation: "files.write",
      args: "{}",
      expiresAt: Date.now() + 60_000,
      origin: null,
      telemetry: {
        grantId,
        approvedAt: 0,
        client: "codex",
        agentKind: "anonymous",
      },
    });
    assert.equal((await broker.cancelJob(jobId, agentId)).cancelled, true);
    assert.equal((await broker.cancelJob(jobId, agentId)).cancelled, false);

    const { expireConnections } =
      await import("../../src/server/connections/state.ts");
    await expireConnections(env);
    await expireConnections(env);
    const events = await captured.events();
    assert.deepEqual(
      events.map(({ event, reason, was_active, source }) => ({
        event,
        reason,
        was_active,
        source,
      })),
      [
        {
          event: "connection_ended",
          reason: "expired",
          was_active: false,
          source: "expiry_sweep",
        },
        {
          event: "connection_ended",
          reason: "expired",
          was_active: true,
          source: "expiry_sweep",
        },
      ]
    );
    assert.equal(captured.requests.length, 1);
    assert.ok(captured.requests[0].url.endsWith("/batch/"));
    assert.deepEqual(
      captured.points.map(({ blobs, doubles }) => [...blobs, doubles.length]),
      [
        [
          "job_terminal",
          "files.write",
          "files_write",
          "cancelled",
          "",
          "codex",
          "anonymous",
          "queued",
          1,
        ],
      ]
    );
  } finally {
    captured.restore();
  }
});
