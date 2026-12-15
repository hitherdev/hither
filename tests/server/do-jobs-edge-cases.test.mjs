import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { test } from "vite-plus/test";

import { credentialFixture } from "../support/credential-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("do jobs edge cases", async () => {
  const { db, env, fetch, DeviceConnection, helperProtocolVersion } =
    await workerFixture();
  const device = randomUUID();
  const grant = randomUUID();
  const access =
    '{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}';
  const fixtures = credentialFixture(db, fetch, "https://fixture.test", "edge");
  const identity = fixtures.agent("alice");
  db.prepare(
    "INSERT INTO devices(id,name,token_hash,protocol) VALUES (?,'fixture',?,?)"
  ).run(
    device,
    createHash("sha256").update("device").digest("hex"),
    helperProtocolVersion
  );
  db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions,approved_permissions) VALUES(?1,?2,?3,'active',0,0,?4,?5,?5)"
  ).run(grant, identity.agentId, device, access, access);

  // 1. REST /api/invoke refuses requestId with whitespace so handles stay valid.
  const spaced = await fetch("https://fixture.test/api/invoke", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${identity.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      deviceId: device,
      operation: "files.read",
      args: { path: "/fixture" },
      requestId: "build 42",
    }),
  });
  assert.equal(spaced.status, 400);
  assert.equal((await spaced.json()).error, "invalid_invocation");

  // Set up a broker with controllable sockets and R2.
  let alarm = null;
  let sockets = [];
  const background = [];
  const makeSocket = () => {
    let attachment = {
      connectedAt: Date.now(),
      protocol: helperProtocolVersion,
    };
    return {
      readyState: 1,
      sent: [],
      send(payload) {
        this.sent.push(JSON.parse(payload));
      },
      close() {
        this.readyState = 3;
      },
      deserializeAttachment: () => attachment,
      serializeAttachment(next) {
        attachment = next;
      },
    };
  };
  const ctx = {
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (time) => {
        alarm = time;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    waitUntil: (promise) => background.push(promise),
    getWebSockets: () => sockets,
  };
  const broker = new DeviceConnection(ctx, env);
  env.DEVICES = { getByName: () => broker };

  // 2. Old socket closing must not fail calls already sent on the replacement socket.
  const oldSocket = makeSocket();
  const newSocket = makeSocket();
  sockets = [oldSocket];
  const oldCall = broker.executeOperation({
    id: `${device}.${randomUUID()}`,
    operation: "files.read",
    args: { path: "/old" },
  });
  sockets = [oldSocket, newSocket];
  const newId = `${device}.${randomUUID()}`;
  const newCall = broker.executeOperation({
    id: newId,
    operation: "files.read",
    args: { path: "/new" },
  });
  assert.equal(oldSocket.sent.length, 1);
  assert.equal(newSocket.sent.length, 1);
  broker.webSocketClose(oldSocket, 4001, "replaced", true);
  assert.equal(JSON.parse(await oldCall).error, "outcome_unknown");
  // Malformed frames and progress never settle the pending call.
  let newSettled = false;
  void (async () => {
    await newCall;
    newSettled = true;
  })();
  for (const frame of [
    "not json",
    "null",
    JSON.stringify({ id: 5, ok: true, result: {} }),
    JSON.stringify({ ok: true, result: {} }),
    JSON.stringify({ id: newId, ok: "yes", result: {} }),
    JSON.stringify({ id: newId, ok: false, error: 42 }),
    JSON.stringify({ id: newId, ok: true, progress: { status: "done" } }),
    JSON.stringify({
      id: newId,
      ok: true,
      progress: { status: "running", x: 1 },
    }),
    JSON.stringify({ id: newId, ok: true, progress: { status: "running" } }),
  ]) {
    await broker.webSocketMessage(newSocket, frame);
  }
  await Promise.resolve();
  assert.equal(newSettled, false, "only a valid final reply settles a call");
  await broker.webSocketMessage(
    newSocket,
    JSON.stringify({ id: newId, ok: true, result: { content: "kept" } })
  );
  const newReply = JSON.parse(await newCall);
  assert.equal(newReply.ok, true);
  assert.equal(newReply.result.content, "kept");

  // 3. Reconciling a >24h terminal job with not_found reports outcome_unknown,
  //    while a fresh (<24h) one still reports terminal_not_delivered.
  const staleId = `${device}.${randomUUID()}`;
  const freshId = `${device}.${randomUUID()}`;
  const now = Date.now();
  const insertDispatchedTerminal = (id, dispatchedAt) => {
    ctx.storage.sql.exec(
      "INSERT INTO calls(id,agent_id,operation,kind,status,started_at) VALUES(?,?,'shell.exec','job',NULL,?)",
      id,
      identity.agentId,
      dispatchedAt
    );
    ctx.storage.sql.exec(
      "INSERT INTO jobs(id,agent_id,grant_id,operation,args,status,submitted_at,expires_at,dispatched_at,updated_at,retain_until) VALUES(?,?,?,'shell.exec',NULL,'running',?,?,?,?,?)",
      id,
      identity.agentId,
      grant,
      dispatchedAt,
      dispatchedAt + 60_000,
      dispatchedAt,
      dispatchedAt,
      dispatchedAt + 86_400_000 * 30
    );
  };
  insertDispatchedTerminal(staleId, now - 25 * 3_600_000);
  insertDispatchedTerminal(freshId, now - 60_000);
  const origExecute = broker.executeOperation.bind(broker);
  broker.executeOperation = async (call) => {
    if (call.operation === "request.resolve") {
      return JSON.stringify({
        id: call.id,
        ok: true,
        result: { state: "unknown", reason: "not_found" },
      });
    }
    return await origExecute(call);
  };
  await broker.reconcile(now);
  assert.equal(
    (await broker.getJob(staleId, identity.agentId)).status,
    "outcome_unknown"
  );
  const freshJob = await broker.getJob(freshId, identity.agentId);
  assert.equal(freshJob.status, "failed");
  assert.equal(freshJob.error, "terminal_not_delivered");

  // 4. Revoked connection terminal reply strips stdout/stderr result.
  const revokedId = `${device}.${randomUUID()}`;
  insertDispatchedTerminal(revokedId, now - 10_000);
  db.prepare(
    "UPDATE connections SET status='ended', ended_reason='revoked', ended_at=? WHERE id=?"
  ).run(now, grant);
  await broker.webSocketMessage(
    newSocket,
    JSON.stringify({
      id: revokedId,
      ok: true,
      result: { stdout: "secret output", stderr: "secret err", exitCode: 0 },
    })
  );
  const revokedJob = await broker.getJob(revokedId, identity.agentId);
  assert.equal(revokedJob.status, "failed");
  assert.equal(revokedJob.error, "connection_revoked");
  assert.equal(revokedJob.reply?.result, undefined);

  // 5. Persistent R2 delete failure backs off the retention alarm by 60s.
  const r2FailId = `${device}.${randomUUID()}`;
  const past = now - 5000;
  ctx.storage.sql.exec(
    "INSERT INTO calls(id,agent_id,operation,kind,status,started_at) VALUES(?,?,'files.read','job',NULL,?)",
    r2FailId,
    identity.agentId,
    past
  );
  ctx.storage.sql.exec(
    "INSERT INTO jobs(id,agent_id,grant_id,operation,args,status,submitted_at,expires_at,dispatched_at,updated_at,retain_until) VALUES(?,?,?,'files.read',NULL,'completed',?,?,?,?,?)",
    r2FailId,
    identity.agentId,
    grant,
    past,
    past,
    past,
    past,
    past
  );
  ctx.storage.sql.exec(
    "INSERT INTO job_results(job_id,reply,in_r2) VALUES(?,NULL,1)",
    r2FailId
  );
  const origDelete = env.BULK.delete.bind(env.BULK);
  env.BULK.delete = async () => {
    throw new Error("r2_unavailable");
  };
  try {
    alarm = null;
    const beforeAlarm = Date.now();
    await broker.alarm();
    assert.ok(
      alarm !== null && alarm >= beforeAlarm + 55_000,
      `expected ~60s prune backoff alarm, got ${alarm - beforeAlarm}ms`
    );
  } finally {
    env.BULK.delete = origDelete;
  }

  // 6. Overlapping large R2 replies for one running job must preserve the stored R2 object.
  const r2RaceId = `${device}.${randomUUID()}`;
  const largePayload = "x".repeat(2_000_000);
  ctx.storage.sql.exec(
    "INSERT INTO calls(id,agent_id,operation,kind,status,started_at) VALUES(?,?,'files.read','job',NULL,?)",
    r2RaceId,
    identity.agentId,
    now
  );
  ctx.storage.sql.exec(
    "INSERT INTO jobs(id,agent_id,grant_id,operation,args,status,submitted_at,expires_at,dispatched_at,updated_at,retain_until) VALUES(?,?,?,'files.read',NULL,'running',?,?,?,?,?)",
    r2RaceId,
    identity.agentId,
    grant,
    now,
    now + 60_000,
    now,
    now,
    now + 120_000
  );
  const origPut = env.BULK.put.bind(env.BULK);
  env.BULK.put = async (key, value) => {
    await Promise.resolve();
    await origPut(key, value);
    await Promise.resolve();
  };
  try {
    const r2Call = broker.executeOperation({
      id: r2RaceId,
      operation: "files.read",
      args: { path: "/big" },
    });
    const frameA = JSON.stringify({
      id: r2RaceId,
      ok: true,
      result: { tag: "a", content: largePayload },
    });
    const frameB = JSON.stringify({
      id: r2RaceId,
      ok: true,
      result: { tag: "b", content: largePayload },
    });
    await Promise.all([
      broker.webSocketMessage(newSocket, frameA),
      broker.webSocketMessage(newSocket, frameB),
    ]);
    await r2Call;
  } finally {
    env.BULK.put = origPut;
  }
  const r2RaceJob = await broker.getJob(r2RaceId, identity.agentId);
  assert.equal(r2RaceJob.status, "completed");
  assert.equal(r2RaceJob.inR2, true);
  const storedR2 = await env.BULK.get(`job-results/${r2RaceId}`);
  assert.ok(storedR2, "expected R2 object to survive concurrent replies");
  const parsedR2 = JSON.parse(await storedR2.text());
  assert.equal(parsedR2.ok, true);
  assert.equal(parsedR2.result?.content?.length, largePayload.length);

  console.log(
    "PASS: requestId whitespace refusal, per-socket pending isolation, >24h terminal reconciliation, revoked output stripping, prune error backoff, and concurrent R2 reply preservation"
  );
});
