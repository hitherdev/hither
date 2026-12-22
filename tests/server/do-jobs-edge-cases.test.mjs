import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { test, vi } from "vite-plus/test";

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

  // Call-log bookkeeping. A warm logged direct read costs one insert and one
  // guarded update; its replies, heartbeats and unlogged polls never touch
  // the job store, and unchanged agent labels are not rewritten.
  sockets = [newSocket];
  const statements = [];
  const exec = ctx.storage.sql.exec.bind(ctx.storage.sql);
  ctx.storage.sql.exec = (query, ...binds) => {
    statements.push(query);
    return exec(query, ...binds);
  };
  const owner = {
    agentId: identity.agentId,
    grantId: grant,
    grantExpiresAt: null,
    telemetry: {
      grantId: grant,
      approvedAt: 0,
      client: "other",
      agentKind: "account",
    },
  };
  const directRead = async (requestId, frames = []) => {
    const id = `${device}.${requestId}`;
    const running = broker.runCall(
      {
        id,
        operation: "files.read",
        args: { path: "/fixture" },
        deadline: Date.now() + 30_000,
      },
      owner
    );
    for (const frame of [
      ...frames,
      { id, ok: true, result: { content: "x" } },
    ]) {
      await broker.webSocketMessage(newSocket, JSON.stringify(frame));
    }
    return JSON.parse(await running);
  };
  await directRead(randomUUID());
  statements.length = 0;
  const warmId = randomUUID();
  const warmRead = await directRead(warmId, [
    { id: `${device}.${warmId}`, ok: true, progress: { status: "running" } },
  ]);
  assert.equal(warmRead.ok, true);
  assert.deepEqual(
    statements.map((query) => query.split(" ").slice(0, 3).join(" ")),
    ['insert into "calls"', 'update "calls" set'],
    `a warm logged read runs two call-log statements, got ${statements.join(" | ")}`
  );
  assert.equal(broker.getCall(`${device}.${warmId}`).status, "completed");
  statements.length = 0;
  const pollId = `${device}.${randomUUID()}`;
  const poll = broker.executeOperation({
    id: pollId,
    operation: "shell.status",
    args: {},
  });
  for (const frame of [
    { id: pollId, ok: true, progress: { status: "running" } },
    { id: pollId, ok: true, result: { sessions: [] } },
    { id: pollId, ok: true, progress: { status: "running" } },
  ]) {
    await broker.webSocketMessage(newSocket, JSON.stringify(frame));
  }
  assert.equal(JSON.parse(await poll).ok, true);
  assert.ok(
    !newSocket.sent.some(
      (frame) =>
        frame.type === "result.delivered" &&
        [pollId, `${device}.${warmId}`].includes(frame.id)
    ),
    "direct reads have no helper receipt to acknowledge"
  );
  assert.deepEqual(
    statements,
    [],
    "unlogged polls and stray heartbeats run no SQL"
  );
  assert.equal(
    (await directRead(warmId)).error,
    "duplicate_request_id",
    "a reused ID is still refused"
  );

  // Calls prune the log in batches of 100. A backlog keeps draining on the
  // next calls; only a finished sweep waits an hour.
  ctx.storage.sql.exec(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
     INSERT INTO calls(id,agent_id,operation,kind,status,started_at)
     SELECT 'stale.' || i, ?, 'files.read', 'direct', 'completed', ? FROM n`,
    identity.agentId,
    Date.now() - 31 * 86_400_000
  );
  const staleCalls = () =>
    ctx.storage.sql
      .exec("SELECT count(*) AS n FROM calls WHERE id LIKE 'stale.%'")
      .toArray()[0].n;
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.now() + 61 * 60_000,
  });
  try {
    const left = [];
    for (let i = 0; i < 3; i++) {
      await directRead(randomUUID());
      left.push(staleCalls());
    }
    assert.deepEqual(left, [150, 50, 0]);
  } finally {
    vi.useRealTimers();
  }

  // Search can use eight seconds, and a cold backend may take as long.
  // Keep each reply inline and acknowledge only calls with a helper receipt.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const [operation, args, receipt] of [
      ["files.search", { path: "/", query: "test" }, false],
      ["browser.call", { name: "take_snapshot" }, false],
      ["desktop.call", { name: "desktop_screenshot" }, false],
      [
        "browser.call",
        { name: "take_screenshot", arguments: { filePath: "a.png" } },
        true,
      ],
      [
        "desktop.call",
        { name: "desktop_screenshot", arguments: { output: "a.png" } },
        true,
      ],
      ["browser.call", { name: "click" }, true],
    ]) {
      const id = `${device}.${randomUUID()}`;
      const running = broker.runCall(
        { id, operation, args, deadline: Date.now() + 30_000 },
        owner
      );
      await vi.advanceTimersByTimeAsync(8500);
      await broker.webSocketMessage(
        newSocket,
        JSON.stringify({ id, ok: true, result: "inline" })
      );
      assert.equal(JSON.parse(await running).result, "inline", operation);
      assert.equal(broker.getCall(id).status, "completed");
      assert.equal(
        newSocket.sent.some(
          (frame) => frame.id === id && frame.type === "result.delivered"
        ),
        receipt,
        args.name
      );
    }
  } finally {
    vi.useRealTimers();
  }

  // A call still running when the privacy prompt opens becomes a job; its
  // heartbeats and final reply then reach the job store.
  const promptId = `${device}.${randomUUID()}`;
  const prompted = broker.runCall(
    {
      id: promptId,
      operation: "files.read",
      args: { path: "/fixture" },
      deadline: Date.now() + 30_000,
    },
    owner
  );
  await broker.webSocketMessage(
    newSocket,
    JSON.stringify({
      id: promptId,
      ok: true,
      progress: { status: "waiting_on_person" },
    })
  );
  assert.equal(JSON.parse(await prompted).ok, true);
  assert.equal(broker.getJob(promptId, identity.agentId).status, "running");
  await broker.webSocketMessage(
    newSocket,
    JSON.stringify({
      id: promptId,
      ok: true,
      progress: { status: "running" },
    })
  );
  assert.equal(
    broker.getJob(promptId, identity.agentId).progress.status,
    "running",
    "an adopted call's heartbeat reaches its job"
  );
  statements.length = 0;
  await broker.webSocketMessage(
    newSocket,
    JSON.stringify({ id: promptId, ok: true, result: { content: "late" } })
  );
  await Promise.all(background);
  assert.equal(
    statements.filter((query) => query.startsWith('update "calls"')).length,
    0,
    "an adopted call never tries to finish as a direct call"
  );
  assert.equal(
    statements.filter((query) =>
      query.includes('from "jobs" where "jobs"."id" = ?')
    ).length,
    1,
    "the socket stores the job reply once, with no follow-up lookup"
  );
  const adopted = broker.getJob(promptId, identity.agentId);
  assert.equal(adopted.status, "completed");
  assert.equal(JSON.parse(adopted.reply).result.content, "late");
  assert.ok(
    newSocket.sent.some(
      (frame) => frame.type === "result.delivered" && frame.id === promptId
    ),
    "the adopted job's reply is acknowledged once stored"
  );

  // Recovery settles an uncertain call once; a settled call stays settled.
  const unsure = `${device}.${randomUUID()}`;
  broker.reserveCall(unsure, identity.agentId, "files.write");
  broker.finishCall(unsure, "outcome_unknown");
  broker.finishCall(unsure, "completed");
  assert.equal(broker.getCall(unsure).status, "completed");
  broker.finishCall(unsure, "failed");
  assert.equal(
    broker.getCall(unsure).status,
    "completed",
    "a settled call is not rewritten"
  );

  // History hides calls past retention; cleanup is hourly and spares a call
  // whose job is still kept, since that row reserves the job's ID.
  const old = Date.now() - 31 * 86_400_000;
  const oldPlain = `${device}.${randomUUID()}`;
  const oldJob = `${device}.${randomUUID()}`;
  exec(
    "INSERT INTO calls(id,agent_id,operation,kind,status,started_at) VALUES(?,?,'files.read','direct','completed',?),(?,?,'shell.exec','job',NULL,?)",
    oldPlain,
    identity.agentId,
    old,
    oldJob,
    identity.agentId,
    old
  );
  exec(
    "INSERT INTO jobs(id,agent_id,grant_id,operation,args,status,submitted_at,expires_at,dispatched_at,updated_at,retain_until) VALUES(?,?,?,'shell.exec',NULL,'running',?,?,?,?,?)",
    oldJob,
    identity.agentId,
    grant,
    old,
    Date.now() + 3_600_000,
    old,
    Date.now(),
    Date.now() + 7_200_000
  );
  const visible = new Set(
    broker.listCalls(identity.agentId).map((row) => row.id)
  );
  assert.ok(!visible.has(oldPlain) && !visible.has(oldJob));
  assert.ok(broker.getCall(oldPlain), "hidden is not yet deleted");
  broker.callPruneAt = 0;
  broker.reserveCall(
    `${device}.${randomUUID()}`,
    identity.agentId,
    "files.stat"
  );
  assert.equal(broker.getCall(oldPlain), null);
  assert.ok(broker.getCall(oldJob), "a kept job's call row survives");
  exec("UPDATE jobs SET status='failed' WHERE id=?", oldJob);

  // Pages continue strictly older in (started_at, id) order.
  const firstPage = broker.listCalls(identity.agentId, null, 2);
  const nextPage = broker.listCalls(identity.agentId, null, 2, {
    at: firstPage[1].started_at,
    id: firstPage[1].id,
  });
  assert.equal(firstPage.length, 2);
  assert.ok(nextPage.length > 0);
  assert.ok(
    nextPage.every(
      (row) =>
        row.started_at < firstPage[1].started_at ||
        (row.started_at === firstPage[1].started_at && row.id < firstPage[1].id)
    )
  );
  ctx.storage.sql.exec = exec;

  // 6. Two overlapping final frames for one large running job settle it once:
  //    the result spills to R2 once, survives, and both frames are acknowledged
  //    only after it is durable.
  db.prepare(
    "UPDATE connections SET status='active', ended_reason=NULL, ended_at=NULL WHERE id=?"
  ).run(grant);
  const largeId = `${device}.${randomUUID()}`;
  insertDispatchedTerminal(largeId, Date.now());
  ctx.storage.sql.exec(
    "UPDATE jobs SET operation='files.read', expires_at=? WHERE id=?",
    Date.now() + 60_000,
    largeId
  );
  // The first upload holds until both frames have arrived.
  const puts = [];
  let uploading;
  const uploadStarted = new Promise((resolve) => {
    uploading = resolve;
  });
  let finishUpload;
  const uploadHeld = new Promise((resolve) => {
    finishUpload = resolve;
  });
  const origPut = env.BULK.put.bind(env.BULK);
  env.BULK.put = async (key, value) => {
    puts.push(key);
    uploading();
    await uploadHeld;
    await origPut(key, value);
  };
  const largeSocket = makeSocket();
  sockets = [largeSocket];
  const delivery = origExecute(
    { id: largeId, operation: "files.read", args: { path: "/large" } },
    { job: true }
  );
  const largeFrame = JSON.stringify({
    id: largeId,
    ok: true,
    result: { content: "a".repeat(2_000_000) },
  });
  try {
    const frames = Promise.all([
      broker.webSocketMessage(largeSocket, largeFrame),
      broker.webSocketMessage(largeSocket, largeFrame),
    ]);
    await uploadStarted;
    assert.equal(
      largeSocket.sent.filter((frame) => frame.type === "result.delivered")
        .length,
      0,
      "nothing is acknowledged before the result is durable"
    );
    finishUpload();
    await frames;
    await delivery;
  } finally {
    env.BULK.put = origPut;
  }
  assert.equal(puts.length, 1, "one settlement writes the spilled result");
  assert.equal(
    largeSocket.sent.filter((frame) => frame.type === "result.delivered")
      .length,
    2,
    "each frame is acknowledged"
  );
  for (const reader of [broker, new DeviceConnection(ctx, env)]) {
    const settled = reader.getJob(largeId, identity.agentId);
    assert.equal(settled.status, "completed");
    assert.equal(settled.inR2, true);
  }
  const spilled = await env.BULK.get(`job-results/${largeId}`);
  assert.ok(spilled, "the winning result stays in R2");
  assert.equal(
    JSON.parse(await spilled.text()).result.content.length,
    2_000_000
  );

  console.log(
    "PASS: requestId whitespace refusal, per-socket pending isolation, >24h terminal reconciliation, revoked output stripping, prune error backoff, and duplicate final frames"
  );
});
