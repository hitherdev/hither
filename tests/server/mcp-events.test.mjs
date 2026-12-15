import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { test } from "vite-plus/test";

import {
  endConnection,
  extendConnection,
} from "../../src/server/connections/state.ts";
import { connections } from "../../src/server/db/schema.ts";
import { sanitizeErrorCode } from "../../src/server/events/catalog.ts";
import { maxRequestBytes } from "../../src/server/http.ts";
import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

const origin = "https://events.fixture.test";
const modernHeaders = (token, method, extra = {}) => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2026-07-28",
  "Mcp-Method": method,
  ...extra,
});

const modernEnvelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

function makeSecret() {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

function verifySignature(secret, headers, body) {
  const webhookId = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signature = headers.get("webhook-signature") ?? "";
  assert.ok(webhookId, "webhook-id header must be present");
  assert.ok(timestamp, "webhook-timestamp header must be present");
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${webhookId}.${timestamp}.${body}`).digest("base64")}`;
  assert.ok(
    signature.split(" ").includes(expected),
    `Expected signature ${expected} in ${signature}`
  );
}

async function setupAccountWithDevice(fixture, helpers, existing) {
  const { db, env, consoleRoute, fetch: backend } = fixture;
  const accountId = existing?.accountId ?? randomUUID();
  db.prepare(
    "INSERT OR IGNORE INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)"
  ).run(
    accountId,
    "Owner",
    `${accountId}@example.test`,
    Date.now(),
    Date.now()
  );
  const enrollment = await (
    await consoleRoute(
      new Request(`${origin}/api/console/enrollment`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
      accountId
    )
  ).json();
  const deviceToken = randomBytes(32).toString("hex");
  const enrolled = await (
    await backend(`${origin}/api/enrollment/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: enrollment.code,
        name: "Secret MacBook Name",
        deviceToken,
      }),
    })
  ).json();
  const agent =
    existing?.agent ?? (await helpers.account("Wakeup Agent", accountId));
  const pending = await helpers.connect(agent.token);
  const granted = await helpers.api("/api/devices/grant", deviceToken, {
    code: pending.code,
  });
  assert.equal(granted.status, 201);
  return {
    accountId,
    deviceId: enrolled.deviceId,
    deviceToken,
    agent,
    connectionId: pending.connectionId,
  };
}

async function mcpModern(
  backend,
  token,
  method,
  params,
  extraHeaders = {},
  id = 1
) {
  const response = await backend(`${origin}/mcp`, {
    method: "POST",
    headers: modernHeaders(token, method, extraHeaders),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: modernEnvelope },
    }),
  });
  return { status: response.status, body: await response.json() };
}

test("settlement errors expose only known operation codes", () => {
  assert.equal(sanitizeErrorCode("private_document"), "operation_failed");
  assert.equal(sanitizeErrorCode("transfer_not_found"), "transfer_not_found");
  assert.equal(sanitizeErrorCode(null), null);
});

test("chunked MCP POST stops reading at the byte limit", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const agent = await agentFixture(fixture, origin).account("Stream client");
  let reads = 0;
  const response = await fixture.fetch(`${origin}/mcp`, {
    method: "POST",
    headers: modernHeaders(agent.token, "events/list"),
    duplex: "half",
    body: new ReadableStream(
      {
        pull(controller) {
          if (++reads < 3) {
            controller.enqueue(new Uint8Array(maxRequestBytes / 2 + 1));
          } else {
            controller.close();
          }
        },
      },
      { highWaterMark: 0 }
    ),
  });
  assert.equal(response.status, 413);
  assert.equal(reads, 2);
});

test("legacy 2025-06-18 non-leak, modern server/discover, Mcp-Name -32020, and anonymous poll-only", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { db, env, fetch: backend } = fixture;
  env.BETTER_AUTH_URL = origin;
  env.DEVICES = { getByName: () => ({ connected: async () => true }) };
  const helpers = agentFixture(fixture, origin);
  const { agent, deviceId } = await setupAccountWithDevice(fixture, helpers);

  // 1. Legacy 2025-06-18 initialize must NOT leak events capabilities or methods.
  const legacyInit = await backend(`${origin}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${agent.token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "legacy-client", version: "1.0" },
      },
    }),
  });
  assert.equal(legacyInit.status, 200);
  const legacyInitBody = await legacyInit.json();
  assert.equal(
    legacyInitBody.result.capabilities.events,
    undefined,
    "Legacy 2025-06-18 must not advertise capabilities.events"
  );
  assert.equal(
    legacyInitBody.result.capabilities.extensions?.[
      "io.modelcontextprotocol/events"
    ],
    undefined,
    "Legacy 2025-06-18 must not advertise events extension"
  );
  const legacyEventsList = await backend(`${origin}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${agent.token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "events/list",
      params: {},
    }),
  });
  const legacyEventsBody = await legacyEventsList.json();
  assert.equal(
    legacyEventsBody.error?.code,
    -32_601,
    "Legacy 2025-06-18 must not register events/list"
  );

  // 2. Modern 2026-07-28 server/discover advertises BOTH events keys.
  const discover = await mcpModern(backend, agent.token, "server/discover", {});
  assert.equal(discover.status, 200);
  assert.deepEqual(
    discover.body.result.capabilities.extensions?.[
      "io.modelcontextprotocol/events"
    ],
    {},
    "Modern server/discover must advertise io.modelcontextprotocol/events extension"
  );
  assert.deepEqual(
    discover.body.result.capabilities.events,
    {},
    "Modern server/discover must also advertise top-level events capability"
  );

  // 3. events/list sets cache hints, rejects bad cursor, and skips D1 syncMcpAgent writes.
  db.prepare("UPDATE agents SET last_seen_at = 1000 WHERE id = ?").run(
    agent.agentId
  );
  const listRes = await mcpModern(backend, agent.token, "events/list", {});
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.result.cacheScope, "private");
  assert.ok(listRes.body.result.ttlMs > 0);
  assert.deepEqual(
    listRes.body.result.events.map((e) => e.name),
    ["job.settled", "transfer.settled", "connection.changed"]
  );
  assert.deepEqual(listRes.body.result.events[0].delivery, ["poll", "webhook"]);
  const handles = {
    "job.settled": "jobId",
    "transfer.settled": "transferHandle",
    "connection.changed": "connectionId",
  };
  for (const { name, payloadSchema } of listRes.body.result.events) {
    assert.equal(payloadSchema?.type, "object", `${name} describes its data`);
    const handle = handles[name];
    assert.ok(payloadSchema.required.includes(handle));
    assert.equal(payloadSchema.properties[handle].type, "string");
    assert.equal(payloadSchema.properties.status.type, "string");
  }
  assert.equal(
    db
      .prepare("SELECT last_seen_at FROM agents WHERE id = ?")
      .get(agent.agentId).last_seen_at,
    1000,
    "events/list must skip syncMcpAgent D1 writes"
  );
  const badCursorList = await mcpModern(backend, agent.token, "events/list", {
    cursor: "bogus",
  });
  assert.equal(badCursorList.body.error?.code, -32_602);

  // 4. Mcp-Name mismatch returns HTTP 400 + JSON-RPC -32020 preserving id.
  const mismatch = await mcpModern(
    backend,
    agent.token,
    "events/poll",
    { name: "job.settled" },
    { "Mcp-Name": "transfer.settled" },
    99
  );
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.id, 99);
  assert.equal(mismatch.body.error.code, -32_020);

  // 5. events/poll works and returns nextPollMs: 30000 without updating last_seen_at.
  const poll = await mcpModern(backend, agent.token, "events/poll", {
    name: "connection.changed",
    cursor: null,
  });
  assert.equal(poll.status, 200);
  assert.equal(poll.body.result.nextPollMs, 30_000);
  assert.equal(
    db
      .prepare("SELECT last_seen_at FROM agents WHERE id = ?")
      .get(agent.agentId).last_seen_at,
    1000,
    "events/poll must skip syncMcpAgent D1 writes"
  );

  // 5b. A request carrying unchanged client info writes the agent's identity
  //     at most once a minute; a stale last-seen or changed name still writes.
  const discoverAs = async (name) =>
    await backend(`${origin}/mcp`, {
      method: "POST",
      headers: modernHeaders(agent.token, "server/discover", {}),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: {
          _meta: {
            ...modernEnvelope,
            "io.modelcontextprotocol/clientInfo": { name, version: "1.2.3" },
          },
        },
      }),
    });
  const seen = db.prepare(
    "SELECT client_name, client_version, last_seen_at FROM agents WHERE id = ?"
  );
  const agentWrites = [];
  const prepareStatement = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (query) => {
    if (/^update "agents"/i.test(query)) {
      agentWrites.push(query);
    }
    return prepareStatement(query);
  };
  try {
    assert.equal((await discoverAs("Fixture")).status, 200);
    const first = seen.get(agent.agentId);
    assert.equal(first.client_name, "Fixture");
    assert.equal(first.client_version, "1.2.3");
    assert.ok(first.last_seen_at > 1000);
    agentWrites.length = 0;
    assert.equal((await discoverAs("Fixture")).status, 200);
    assert.deepEqual(
      agentWrites,
      [],
      "Unchanged client info within the window skips the identity write"
    );
    db.prepare("UPDATE agents SET last_seen_at = ? WHERE id = ?").run(
      Date.now() - 120_000,
      agent.agentId
    );
    await discoverAs("Fixture");
    assert.ok(
      seen.get(agent.agentId).last_seen_at > Date.now() - 60_000,
      "A stale last-seen time is refreshed"
    );
    await discoverAs("Renamed");
    assert.equal(
      seen.get(agent.agentId).client_name,
      "Renamed",
      "A changed client name is written at once"
    );
  } finally {
    env.DB.prepare = prepareStatement;
  }

  // 6. Anonymous agent gets poll-only in events/list and -32024 on events/subscribe.
  const guest = await helpers.anonymous("Guest Bot");
  const guestList = await mcpModern(backend, guest.token, "events/list", {});
  assert.deepEqual(guestList.body.result.events[0].delivery, ["poll"]);
  const guestSub = await mcpModern(backend, guest.token, "events/subscribe", {
    name: "job.settled",
    delivery: {
      url: "https://webhooks.example.com/hither?token=abc",
      secret: makeSecret(),
    },
  });
  assert.equal(guestSub.body.error?.code, -32_024);

  // 7. Egress blocks IP literals, custom ports, HTTP, and Hither's own host.
  for (const badUrl of [
    "http://webhooks.example.com/hook",
    "https://webhooks.example.com:8443/hook",
    "https://127.0.0.1/hook",
    "https://events.fixture.test/hook",
    "https://sub.events.fixture.test/hook",
    "https://webhooks.example.com/../secret",
  ]) {
    const res = await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      arguments: { deviceIds: [deviceId] },
      delivery: { url: badUrl, secret: makeSecret() },
    });
    assert.equal(
      res.body.error?.code,
      -32_027,
      `Expected -32027 egress block for ${badUrl}`
    );
  }
});

test("generation race (unsubscribe + re-subscribe mid-POST) and revokeAgent during in-flight subscribe", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { db, env, fetch: backend, consoleRoute } = fixture;
  env.BETTER_AUTH_URL = origin;
  env.DEVICES = { getByName: () => ({ connected: async () => true }) };
  const helpers = agentFixture(fixture, origin);
  const { accountId, agent, deviceId, connectionId } =
    await setupAccountWithDevice(fixture, helpers);

  const secret = makeSecret();
  const hookUrl = "https://receiver.example.com/events?k=1";
  const originalFetch = globalThis.fetch;
  let holdDelivery = null;
  let deliveryStarted = null;
  let holdVerify = null;
  let verifyStarted = null;

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === hookUrl) {
      const text = String(init?.body ?? "");
      const body = JSON.parse(text);
      verifySignature(secret, new Headers(init?.headers), text);
      if (body.type === "verification") {
        verifyStarted?.();
        if (holdVerify) {
          await holdVerify;
        }
        return Response.json({ challenge: body.challenge });
      }
      if (body.name === "job.settled") {
        deliveryStarted?.();
        if (holdDelivery) {
          await holdDelivery;
        }
        return new Response("boom", { status: 500 });
      }
      return new Response(null, { status: 204 });
    }
    return await originalFetch(input, init);
  };

  try {
    // Subscribe without Mcp-Name header (AI SDK / ChatGPT compat).
    const sub1 = await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: hookUrl, secret },
    });
    assert.equal(sub1.status, 200);
    assert.ok(sub1.body.result.id.startsWith("sub_"));

    const agentDo = env.AGENT_EVENTS.getByName(agent.agentId);
    const gen1 = agentDo.__sqlite
      .prepare("SELECT generation FROM subscriptions WHERE id = ?")
      .get(sub1.body.result.id).generation;

    // Hold outbound delivery in flight, then unsubscribe + re-subscribe.
    let releaseDelivery;
    holdDelivery = new Promise((resolve) => {
      releaseDelivery = resolve;
    });
    const started = new Promise((resolve) => {
      deliveryStarted = resolve;
    });
    await agentDo.emit({
      eventKey: `job.settled:${deviceId}.req1`,
      type: "job.settled",
      connectionId,
      deviceId,
      occurredAt: Date.now(),
      data: {
        deviceId,
        jobId: `${deviceId}.req1`,
        operation: "shell.exec",
        status: "completed",
        errorCode: null,
      },
    });
    const alarmRun = agentDo.alarm();
    await started;

    const unsub = await mcpModern(backend, agent.token, "events/unsubscribe", {
      name: "job.settled",
      delivery: { url: hookUrl },
    });
    assert.equal(unsub.status, 200);
    const sub2 = await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: hookUrl, secret },
    });
    assert.equal(sub2.status, 200);
    const gen2 = agentDo.__sqlite
      .prepare(
        "SELECT generation, attempt, last_error FROM subscriptions WHERE id = ?"
      )
      .get(sub2.body.result.id);
    assert.ok(gen2.generation > gen1, "Re-subscribe must increment generation");

    releaseDelivery();
    await alarmRun;

    const afterRace = agentDo.__sqlite
      .prepare(
        "SELECT generation, attempt, last_error FROM subscriptions WHERE id = ?"
      )
      .get(sub2.body.result.id);
    assert.equal(afterRace.generation, gen2.generation);
    assert.equal(
      afterRace.attempt,
      0,
      "Stale gen1 500 must not touch gen2 attempt"
    );
    assert.equal(
      afterRace.last_error,
      null,
      "Stale gen1 500 must not touch gen2 last_error"
    );

    // 2. revokeAgent during in-flight events/subscribe must reject with -32024.
    const hookUrl2 = "https://receiver2.example.com/events";
    let releaseVerify;
    holdVerify = new Promise((resolve) => {
      releaseVerify = resolve;
    });
    const verifyBegun = new Promise((resolve) => {
      verifyStarted = resolve;
    });
    const origMock = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url === hookUrl2 || url === `${hookUrl2}?revoke`) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.type === "verification") {
          verifyStarted?.();
          await holdVerify;
          return Response.json({ challenge: body.challenge });
        }
        return new Response(null, { status: 204 });
      }
      return await origMock(input, init);
    };
    const cancelled = mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: hookUrl2, secret },
    });
    await verifyBegun;
    await mcpModern(backend, agent.token, "events/unsubscribe", {
      name: "job.settled",
      delivery: { url: hookUrl2 },
    });
    releaseVerify();
    assert.equal((await cancelled).body.error.code, -32_602);
    assert.equal(
      agentDo.__sqlite
        .prepare("SELECT count(*) AS n FROM subscriptions WHERE url = ?")
        .get(hookUrl2).n,
      0
    );
    holdVerify = new Promise((resolve) => {
      releaseVerify = resolve;
    });
    const revokeVerifyBegun = new Promise((resolve) => {
      verifyStarted = resolve;
    });
    const inFlightSub = mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: `${hookUrl2}?revoke`, secret },
    });
    await revokeVerifyBegun;

    // Revoke agent while verification is still in flight.
    const revoked = await consoleRoute(
      new Request(`${origin}/api/console/revoke-agent`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: agent.agentId }),
      }),
      env,
      accountId
    );
    assert.equal(revoked.status, 200);
    releaseVerify();

    const subResult = await inFlightSub;
    assert.equal(
      subResult.body.error?.code,
      -32_024,
      "Pre-revoke in-flight subscribe must be rejected with -32024"
    );
    assert.equal(
      agentDo.__sqlite.prepare("SELECT count(*) AS n FROM subscriptions").get()
        .n,
      0,
      "No zombie subscription may remain after revokeAgent"
    );

    // Re-consent later on the same agentId succeeds cleanly (authCheckedAt > terminated_at).
    db.prepare("UPDATE agents SET revoked_at = NULL WHERE id = ?").run(
      agent.agentId
    );
    const reconsented = await helpers.account("Wakeup Agent", accountId);
    // Point reconsented agent's token to the same agentId with a fresh connection.
    const pending2 = await helpers.connect(reconsented.token);
    await helpers.api(
      "/api/devices/grant",
      db.prepare("SELECT token_hash FROM devices WHERE id = ?").get(deviceId)
        ? undefined
        : ""
    );
    assert.ok(pending2.connectionId);
    // Direct DO check that authCheckedAt > terminated_at is allowed on the same agentId.
    const terminatedAt = agentDo.__sqlite
      .prepare("SELECT terminated_at FROM meta WHERE id = 1")
      .get().terminated_at;
    assert.ok(terminatedAt > 0);
    holdVerify = null;
    verifyStarted = null;
    const postReconsent = await agentDo.subscribe({
      agentId: agent.agentId,
      name: "job.settled",
      filter: {},
      canonicalArgsJson: "{}",
      url: hookUrl2,
      urlHost: "receiver2.example.com",
      secret,
      origin,
      authCheckedAt: terminatedAt + 1,
    });
    assert.ok(
      postReconsent.result?.id,
      "Re-consent after revoke must succeed on the same agentId"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a 100-machine filter fits the bind limit; polls hide expired events without deleting them", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { db, env, fetch: backend } = fixture;
  env.BETTER_AUTH_URL = origin;
  env.DEVICES = {
    getByName: () => ({
      connected: async () => true,
      revokeSessions: async () => {},
      connectionExtended: async () => {},
    }),
  };
  const helpers = agentFixture(fixture, origin);
  const { agent, deviceId, connectionId } = await setupAccountWithDevice(
    fixture,
    helpers
  );
  const machines = [{ deviceId, connectionId }];
  const access = '{"read":"all"}';
  for (let index = 1; index < 100; index += 1) {
    const machine = { deviceId: randomUUID(), connectionId: randomUUID() };
    db.prepare(
      "INSERT INTO devices(id,name,token_hash,protocol) VALUES (?,'fixture',?,1)"
    ).run(machine.deviceId, randomUUID());
    db.prepare(
      "INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions) VALUES(?,?,?,'active',0,0,?,?)"
    ).run(
      machine.connectionId,
      agent.agentId,
      machine.deviceId,
      access,
      access
    );
    machines.push(machine);
  }
  const agentDo = env.AGENT_EVENTS.getByName(agent.agentId);
  const now = Date.now();
  for (const [index, machine] of machines.entries()) {
    await agentDo.emit({
      eventKey: `job.settled:${machine.deviceId}.job`,
      type: "job.settled",
      connectionId: machine.connectionId,
      deviceId: machine.deviceId,
      occurredAt: index === 0 ? now : now + index,
      data: {
        deviceId: machine.deviceId,
        jobId: `${machine.deviceId}.job`,
        operation: "files.read",
        status: "completed",
        errorCode: null,
      },
    });
  }
  const filter = { deviceIds: machines.map((machine) => machine.deviceId) };
  const first = await mcpModern(backend, agent.token, "events/poll", {
    name: "job.settled",
    arguments: filter,
    cursor: null,
    maxAgeMs: 86_400_000,
    maxEvents: 100,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.result.events.length, 100);
  const oldest = first.body.result.events[0];
  assert.equal(oldest.data.deviceId, deviceId);

  // The oldest event passes retention while nothing wakes the stream.
  const stored = () =>
    agentDo.__sqlite.prepare("SELECT count(*) AS n FROM events").get().n;
  agentDo.__sqlite
    .prepare("UPDATE events SET occurred_at = ? WHERE event_id = ?")
    .run(now - 86_400_000 - 60_000, oldest.eventId);
  const kept = stored();
  const replay = await mcpModern(backend, agent.token, "events/poll", {
    name: "job.settled",
    arguments: filter,
    cursor: null,
    maxAgeMs: 86_400_000,
    maxEvents: 100,
  });
  assert.equal(replay.status, 200);
  assert.equal(
    replay.body.result.events.length,
    99,
    "expired events are hidden"
  );
  assert.ok(
    replay.body.result.events.every((event) => event.eventId !== oldest.eventId)
  );
  const resumed = await mcpModern(backend, agent.token, "events/poll", {
    name: "job.settled",
    arguments: filter,
    cursor: oldest.cursor.replace(/\d+$/, (seq) => String(Number(seq) - 1)),
    maxEvents: 100,
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.result.events.length, 99);
  assert.equal(stored(), kept, "polls never delete");
  await agentDo.alarm();
  assert.equal(stored(), kept - 1, "the alarm prunes what expired");
});

test("connection.ended suppresses queued retries and poll replays without affecting other connections", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { env, fetch: backend } = fixture;
  env.BETTER_AUTH_URL = origin;
  env.DEVICES = {
    getByName: () => ({
      connected: async () => true,
      revokeSessions: async () => {},
      connectionExtended: async () => {},
    }),
  };
  const helpers = agentFixture(fixture, origin);
  const { accountId, agent, deviceId, connectionId } =
    await setupAccountWithDevice(fixture, helpers);

  const { connectionId: otherConnectionId, deviceId: otherDeviceId } =
    await setupAccountWithDevice(fixture, helpers, { agent, accountId });

  const secret = makeSecret();
  const hookUrl = "https://suppress.example.com/hook";
  const delivered = [];
  let failNextJob = true;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === hookUrl) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.type === "verification") {
        return Response.json({ challenge: body.challenge });
      }
      if (body.name === "job.settled" && failNextJob) {
        failNextJob = false;
        return new Response("retry me", { status: 500 });
      }
      delivered.push(body);
      return new Response(null, { status: 204 });
    }
    return await originalFetch(input, init);
  };

  try {
    await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: hookUrl, secret },
    });
    await mcpModern(backend, agent.token, "events/subscribe", {
      name: "connection.changed",
      delivery: { url: hookUrl, secret },
    });

    const agentDo = env.AGENT_EVENTS.getByName(agent.agentId);
    await agentDo.emit({
      eventKey: `job.settled:${deviceId}.revoked-job`,
      type: "job.settled",
      connectionId,
      deviceId,
      occurredAt: Date.now(),
      data: {
        deviceId,
        jobId: `${deviceId}.revoked-job`,
        operation: "files.read",
        status: "completed",
        errorCode: null,
      },
    });
    // First delivery attempt fails 500 -> stays pending for retry.
    await agentDo.alarm();
    assert.equal(delivered.length, 0);

    // Emit another event on a different active connection.
    await agentDo.emit({
      eventKey: `job.settled:${otherDeviceId}.active-job`,
      type: "job.settled",
      connectionId: otherConnectionId,
      deviceId: otherDeviceId,
      occurredAt: Date.now(),
      data: {
        deviceId: otherDeviceId,
        jobId: `${otherDeviceId}.active-job`,
        operation: "files.read",
        status: "completed",
        errorCode: null,
      },
    });

    fixture.db
      .prepare("UPDATE connections SET access_expires_at = ? WHERE id = ?")
      .run(Date.now() - 1000, otherConnectionId);
    const expired = await agentDo.poll({
      name: "job.settled",
      filter: { deviceIds: [otherDeviceId] },
      maxAgeMs: 60_000,
    });
    assert.deepEqual(expired.result.events, []);
    assert.equal(
      await extendConnection(
        env,
        eq(connections.id, otherConnectionId),
        otherDeviceId,
        otherConnectionId
      ),
      1
    );
    // End the first connection in D1 -> emits connection.changed ended.
    await endConnection(env, eq(connections.id, connectionId), "revoked", {
      source: "setup_page",
    });

    // Fast-forward next_delivery_at to now and run alarm.
    agentDo.__sqlite
      .prepare(
        "UPDATE subscriptions SET next_delivery_at = ? WHERE next_delivery_at IS NOT NULL"
      )
      .run(Date.now() - 1);
    await agentDo.alarm();

    const jobEvents = delivered.filter((e) => e.name === "job.settled");
    const connEvents = delivered.filter(
      (e) =>
        e.name === "connection.changed" && e.data.connectionId === connectionId
    );
    assert.deepEqual(
      jobEvents.map((e) => e.data.jobId),
      [`${otherDeviceId}.active-job`],
      "Revoked connection's queued retry must be suppressed while other connection delivers"
    );
    assert.equal(connEvents.length, 1);
    assert.equal(connEvents[0].data.status, "ended");
    assert.equal(connEvents[0].data.reason, "revoked");

    // Poll replay also suppresses the revoked connection's job.settled event.
    const poll = await mcpModern(backend, agent.token, "events/poll", {
      name: "job.settled",
      maxAgeMs: 60_000,
    });
    assert.deepEqual(
      poll.body.result.events.map((e) => e.data.jobId),
      [`${otherDeviceId}.active-job`]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("broker outbox crash recovery, idle reconnect zero-alarm, and post-ready export expiry silence", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { env, DeviceConnection } = fixture;
  env.BETTER_AUTH_URL = origin;
  const helpers = agentFixture(fixture, origin);
  const { agent, deviceId, connectionId } = await setupAccountWithDevice(
    fixture,
    helpers
  );

  let alarmAt = null;
  const background = [];
  const broker = new DeviceConnection(
    {
      getWebSockets: () => [],
      waitUntil: (promise) => background.push(promise),
      storage: {
        getAlarm: async () => alarmAt,
        setAlarm: async (time) => {
          alarmAt = time;
        },
        deleteAlarm: async () => {
          alarmAt = null;
        },
      },
    },
    env
  );

  // Idle state sets no alarm.
  await broker.alarm();
  assert.equal(alarmAt, null, "Idle broker must not arm an alarm");

  // Simulate AgentEvents RPC failure when job settles (broker crash/eviction recovery).
  const realAgentEvents = env.AGENT_EVENTS;
  let failEmit = true;
  const agentDo = realAgentEvents.getByName(agent.agentId);
  env.AGENT_EVENTS = {
    getByName(id) {
      const target = realAgentEvents.getByName(id);
      return new Proxy(target, {
        get(obj, prop) {
          if (prop === "emit" && failEmit) {
            return async () => {
              throw new Error("simulated_do_rpc_failure");
            };
          }
          const value = obj[prop];
          return typeof value === "function" ? value.bind(obj) : value;
        },
      });
    },
  };

  const jobId = `${deviceId}.${randomUUID()}`;
  const admitted = await broker.queueJob({
    id: jobId,
    agentId: agent.agentId,
    grantId: connectionId,
    operation: "files.stat",
    args: JSON.stringify({ path: "~" }),
    expiresAt: Date.now() + 60_000,
    origin,
  });
  assert.equal(admitted.admission, "queued");
  await broker.cancelJob(jobId, agent.agentId);
  await Promise.allSettled(background.splice(0));

  // Event not delivered yet, but outbox row survived and armed retry alarm.
  const pollBefore = await agentDo.poll({
    name: "job.settled",
    filter: {},
    maxAgeMs: 60_000,
  });
  assert.equal(pollBefore.result.events.length, 0);
  assert.ok(
    alarmAt !== null,
    "Failed outbox flush must arm broker retry alarm"
  );

  // Recover RPC and run broker alarm with due retry time.
  failEmit = false;
  broker.ctx.storage.sql.exec("UPDATE event_outbox SET next_attempt_at = 0");
  await broker.alarm();

  const pollAfter = await agentDo.poll({
    name: "job.settled",
    filter: {},
    maxAgeMs: 60_000,
  });
  assert.equal(pollAfter.result.events.length, 1);
  assert.equal(pollAfter.result.events[0].data.jobId, jobId);
  assert.equal(pollAfter.result.events[0].data.status, "cancelled");
  assert.equal(
    broker.ctx.storage.sql
      .exec("SELECT count(*) AS n FROM event_outbox")
      .toArray()[0].n,
    0,
    "Acked outbox row must be deleted"
  );

  // Transfer events: export ready emits once, post-ready export expiry emits NOTHING.
  const exportId = `${deviceId}.${randomUUID()}`;
  await broker.createTransfer(
    {
      id: exportId,
      agentId: agent.agentId,
      grantId: connectionId,
      direction: "export",
      path: "/tmp/file.bin",
      origin,
      capabilityHash: null,
      policyHash: "hash",
      size: 100,
      uploadId: null,
    },
    1024 * 1024
  );
  await broker.moveTransfer(exportId, "queued", "pending", {});
  await broker.moveTransfer(exportId, "pending", "initializing", { size: 100 });
  await broker.moveTransfer(exportId, "initializing", "uploading", {
    upload_id: "u1",
  });
  await broker.moveTransfer(exportId, "uploading", "completing", {});
  await broker.moveTransfer(exportId, "completing", "ready", {});
  await Promise.allSettled(background.splice(0));
  await broker.flushOutbox();

  // Now expire the already-ready export -> must NEVER emit transfer.settled!
  await broker.endTransfer(exportId, "expired", null);
  await Promise.allSettled(background.splice(0));
  await broker.flushOutbox();

  const transferPoll = await agentDo.poll({
    name: "transfer.settled",
    filter: {},
    maxAgeMs: 60_000,
  });
  assert.deepEqual(
    transferPoll.result.events.map((e) => e.data.status),
    ["ready"],
    "Post-ready export expiration must never emit transfer.settled"
  );
});

test("stalled endpoint fairness, persisted webhook-id across retries, circuit breaker, and notify_agents toggle", async () => {
  const fixture = await workerFixture({ manualEventAlarms: true });
  const { env, fetch: backend, consoleRoute, consoleSnapshot } = fixture;
  env.BETTER_AUTH_URL = origin;
  env.DEVICES = {
    getByName: () => ({
      connected: async () => true,
      revokeSessions: async () => {},
      connectionExtended: async () => {},
    }),
  };
  const helpers = agentFixture(fixture, origin);
  const { accountId, agent, deviceId, deviceToken, connectionId } =
    await setupAccountWithDevice(fixture, helpers);

  const secret = makeSecret();
  const brokenUrl = "https://broken.example.com/hook";
  const healthyUrl = "https://healthy.example.com/hook";
  const brokenCalls = [];
  const healthyCalls = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const text = String(init?.body ?? "");
    const body = JSON.parse(text);
    const headers = new Headers(init?.headers);
    if (body.type === "verification") {
      return Response.json({ challenge: body.challenge });
    }
    if (url === brokenUrl) {
      brokenCalls.push({ webhookId: headers.get("webhook-id"), body });
      return new Response("down", { status: 500 });
    }
    if (url === healthyUrl) {
      verifySignature(secret, headers, text);
      healthyCalls.push({ webhookId: headers.get("webhook-id"), body });
      return new Response(null, { status: 204 });
    }
    return await originalFetch(input, init);
  };

  try {
    await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: brokenUrl, secret },
    });
    await mcpModern(backend, agent.token, "events/subscribe", {
      name: "job.settled",
      delivery: { url: healthyUrl, secret },
    });

    // Dashboard shows both webhook hosts without full URLs or secrets.
    const snap = await consoleSnapshot(env, accountId);
    const dashAgent = snap.agents.find((a) => a.id === agent.agentId);
    assert.deepEqual(
      dashAgent.webhooks.map((w) => ({ host: w.host, count: w.count })),
      [
        { host: "broken.example.com", count: 1 },
        { host: "healthy.example.com", count: 1 },
      ]
    );
    assert.ok(!JSON.stringify(snap).includes(secret));
    assert.ok(!JSON.stringify(snap).includes("/hook"));

    const agentDo = env.AGENT_EVENTS.getByName(agent.agentId);
    for (let i = 1; i <= 3; i++) {
      await agentDo.emit({
        eventKey: `job.settled:${deviceId}.batch-${i}`,
        type: "job.settled",
        connectionId,
        deviceId,
        occurredAt: Date.now(),
        data: {
          deviceId,
          jobId: `${deviceId}.batch-${i}`,
          operation: "shell.exec",
          status: "completed",
          errorCode: null,
        },
      });
    }

    await agentDo.alarm();
    // Healthy endpoint received all 3 events immediately despite broken endpoint failing!
    assert.equal(healthyCalls.length, 3);
    assert.equal(
      healthyCalls[0].webhookId,
      healthyCalls[0].body.eventId,
      "Hybrid compat: webhook-id matches body.eventId"
    );

    // First failed attempt on broken endpoint recorded 1 call; drive 4 more retries -> giveup #1.
    const firstWebhookId = brokenCalls[0].webhookId;
    for (let retry = 0; retry < 4; retry++) {
      agentDo.__sqlite
        .prepare("UPDATE subscriptions SET next_delivery_at = 0 WHERE url = ?")
        .run(brokenUrl);
      await agentDo.alarm();
    }
    assert.equal(brokenCalls.length, 5);
    assert.ok(
      brokenCalls.every((c) => c.webhookId === firstWebhookId),
      "Retries must reuse the exact same persisted webhook-id"
    );

    // Remaining backlog folded into a single gap; drive giveup #2 (5 gap attempts) + giveup #3 -> auto-cancel + terminated!
    const brokenRow = agentDo.__sqlite
      .prepare(
        "SELECT pending_kind, consecutive_giveups FROM subscriptions WHERE url = ?"
      )
      .get(brokenUrl);
    assert.equal(brokenRow.pending_kind, "gap");
    assert.equal(brokenRow.consecutive_giveups, 1);

    // Drive giveup #2 (5 attempts on the folded gap).
    for (let i = 0; i < 5; i++) {
      agentDo.__sqlite
        .prepare("UPDATE subscriptions SET next_delivery_at = 0 WHERE url = ?")
        .run(brokenUrl);
      await agentDo.alarm();
    }
    const gapCalls = brokenCalls.filter((c) => c.body.type === "gap");
    assert.equal(gapCalls.length, 5);
    assert.ok(gapCalls[0].webhookId.startsWith("msg_gap_"));
    assert.ok(
      gapCalls.every((c) => c.webhookId === gapCalls[0].webhookId),
      "Gap retries must reuse deterministic msg_gap_ webhook-id"
    );

    // Emit one more event so giveup #3 trips the circuit breaker and sends terminated!
    await agentDo.emit({
      eventKey: `job.settled:${deviceId}.trip-breaker`,
      type: "job.settled",
      connectionId,
      deviceId,
      occurredAt: Date.now(),
      data: {
        deviceId,
        jobId: `${deviceId}.trip-breaker`,
        operation: "shell.exec",
        status: "completed",
        errorCode: null,
      },
    });
    for (let i = 0; i < 5; i++) {
      agentDo.__sqlite
        .prepare("UPDATE subscriptions SET next_delivery_at = 0 WHERE url = ?")
        .run(brokenUrl);
      await agentDo.alarm();
    }
    assert.equal(
      agentDo.__sqlite
        .prepare("SELECT count(*) AS n FROM subscriptions WHERE url = ?")
        .get(brokenUrl).n,
      0,
      "Circuit breaker must delete subscription after 3 consecutive give-ups"
    );
    assert.ok(
      brokenCalls.some((c) => c.body.type === "terminated"),
      "Circuit breaker must send best-effort terminated envelope"
    );

    const healthyBeforeMuted = healthyCalls.length;
    await agentDo.emit({
      eventKey: `job.settled:${deviceId}.muted-job`,
      type: "job.settled",
      connectionId,
      deviceId,
      occurredAt: Date.now(),
      data: {
        deviceId,
        jobId: `${deviceId}.muted-job`,
        operation: "shell.exec",
        status: "completed",
        errorCode: null,
      },
    });
    // Toggle notify_agents OFF via helper API -> synced to dashboard & suppresses webhooks!
    const toggleOff = await backend(`${origin}/api/device/settings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notifyAgents: false }),
    });
    assert.equal(toggleOff.status, 200);
    assert.deepEqual(await toggleOff.json(), { notifyAgents: false });

    const snapOff = await consoleSnapshot(env, accountId);
    assert.equal(
      snapOff.devices.find((d) => d.id === deviceId).notify_agents,
      false,
      "Helper toggle must sync to dashboard"
    );

    await agentDo.alarm();
    assert.equal(
      healthyCalls.length,
      healthyBeforeMuted,
      "notify_agents OFF must suppress outbound webhooks for that computer"
    );

    // Flip notify_agents back ON from dashboard -> synced to helper API & resumes webhooks!
    const toggleOn = await consoleRoute(
      new Request(`${origin}/api/console/device`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, notifyAgents: true }),
      }),
      env,
      accountId
    );
    assert.equal(toggleOn.status, 200);
    const readHelper = await backend(`${origin}/api/device/settings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.deepEqual(await readHelper.json(), { notifyAgents: true });

    await agentDo.emit({
      eventKey: `job.settled:${deviceId}.unmuted-job`,
      type: "job.settled",
      connectionId,
      deviceId,
      occurredAt: Date.now(),
      data: {
        deviceId,
        jobId: `${deviceId}.unmuted-job`,
        operation: "shell.exec",
        status: "completed",
        errorCode: null,
      },
    });
    const batch = env.DB.batch;
    env.DB.batch = () => {
      throw new Error("D1 unavailable");
    };
    try {
      await agentDo.alarm();
      assert.equal(healthyCalls.length, healthyBeforeMuted);
    } finally {
      env.DB.batch = batch;
    }
    agentDo.__sqlite
      .prepare("UPDATE subscriptions SET next_delivery_at = 0")
      .run();
    await agentDo.alarm();
    assert.equal(healthyCalls.length, healthyBeforeMuted + 1);
    assert.equal(
      healthyCalls.at(-1).body.data.jobId,
      `${deviceId}.unmuted-job`
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
