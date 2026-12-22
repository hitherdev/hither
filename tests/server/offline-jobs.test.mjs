import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { test } from "vite-plus/test";

import { Hither } from "../../dist/sdk/index.js";
import { credentialFixture } from "../support/credential-fixture.mjs";
import { oauthTokenFixture } from "../support/oauth-token-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("offline jobs", async () => {
  const { db, env, fetch, DeviceConnection, helperProtocolVersion } =
    await workerFixture();
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const fullAccess =
    '{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}';
  const fixtures = credentialFixture(
    db,
    fetch,
    "https://fixture.test",
    randomUUID()
  );
  const credential = fixtures.agent("fixture");
  const user = credential.agentId;
  const device = randomUUID();
  const grant = randomUUID();
  db.prepare(
    "INSERT INTO devices(id,name,token_hash,protocol) VALUES (?,'offline',?,?)"
  ).run(device, digest("device"), helperProtocolVersion);
  db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions,approved_permissions) VALUES(?1,?2,?3,'active',0,0,?4,?5,?5)"
  ).run(grant, user, device, fullAccess, fullAccess);
  const setPermissions = (permissions) =>
    db
      .prepare(
        "UPDATE connections SET permissions=?1, approved_permissions=?1 WHERE id=?2"
      )
      .run(permissions, grant);
  const api = new Hither({
    token: credential.token,
    url: "https://fixture.test",
    fetch,
  });

  // The broker's storage is real SQLite. Alarms fire only when the test calls
  // alarm(), and background work is collected so each step can finish it.
  let alarm = null;
  let online = false;
  const background = [];
  const ctx = {
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (value) => {
        alarm = value;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    waitUntil: (promise) => background.push(promise),
    getWebSockets: () =>
      online
        ? [
            {
              deserializeAttachment: () => ({
                protocol: helperProtocolVersion,
              }),
            },
          ]
        : [],
  };
  const delivered = [];
  let execute = async (invocation) =>
    JSON.stringify({
      id: invocation.id,
      ok: true,
      result: { content: "durable result" },
    });
  function startBroker() {
    const started = new DeviceConnection(ctx, env);
    started.executeOperation = async (invocation) => {
      delivered.push(invocation);
      return await execute(invocation);
    };
    return started;
  }
  let broker = startBroker();
  const otherBroker = new DeviceConnection({ getWebSockets: () => [] }, env);
  env.DEVICES = {
    getByName: (id) => (id === device ? broker : otherBroker),
  };
  const jobRows = (query, ...binds) =>
    ctx.storage.sql.exec(query, ...binds).toArray();
  const requestOf = (jobId) => jobId.slice(device.length + 1);
  async function settle() {
    while (background.length) {
      await background.shift();
    }
  }
  /** Fires the broker's alarm, as the platform does, and waits for the drain it starts. */
  async function drain() {
    alarm = null;
    await broker.alarm();
    await settle();
  }
  const submit = async (options = {}) =>
    api.queue(device, "files.read", { path: "/fixture" }, options);

  const first = await submit();
  assert.equal(first.computerState, "offline");
  assert.equal(first.status, "queued");
  assert.equal(
    first.jobId,
    `${device}.${requestOf(first.jobId)}`,
    "a job handle names its computer"
  );
  assert.ok(Math.abs(first.expiresAt - Date.now() - 30 * 60_000) < 1000);
  assert.equal(
    alarm,
    first.expiresAt,
    "an offline queue wakes at its deadline"
  );
  assert.equal((await api.job(first.jobId)).status, "queued");
  await assert.rejects(
    submit({ requestId: requestOf(first.jobId) }),
    /duplicate_request_id/,
    "a queued request ID cannot queue again"
  );
  await assert.rejects(
    api.invoke(
      device,
      "files.read",
      { path: "/fixture" },
      { requestId: requestOf(first.jobId) }
    ),
    /duplicate_request_id/,
    "a queued request ID cannot run directly"
  );
  await assert.rejects(
    new Hither({ url: "https://fixture.test", fetch, token: "builder" }).queue(
      device,
      "files.read",
      { path: "/fixture" }
    ),
    /unauthorized/
  );
  setPermissions(
    '{"read": "all","write": "off","terminal":"sandboxed","browser":false,"mcp":false,"desktop":false}'
  );
  await assert.rejects(
    api.queue(device, "files.write", { path: "/fixture", content: "x" }),
    /device_operation_not_allowed/
  );
  setPermissions(fullAccess);
  await assert.rejects(
    api.queue(device, "shell.exec", { command: "あ".repeat(100_001) }),
    /invalid_operation_arguments/
  );
  await drain();
  assert.equal(delivered.length, 0, "nothing is delivered while offline");

  // A restarted broker finds its jobs in its own storage.
  broker = startBroker();
  online = true;
  await drain();
  assert.equal(
    (await api.job(first.jobId)).reply.result.content,
    "durable result"
  );
  assert.equal(delivered[0].id, first.jobId, "the helper receives the handle");
  assert.equal(delivered[0].policy.authority, grant);
  assert.equal(
    jobRows("SELECT args FROM jobs WHERE id=?", first.jobId)[0].args,
    null,
    "a finished job drops its arguments"
  );
  await assert.rejects(
    submit({ requestId: requestOf(first.jobId) }),
    /duplicate_request_id/
  );
  const cancelled = await submit();
  assert.equal((await api.cancelJob(cancelled.jobId)).cancelled, true);
  await drain();
  assert.equal(delivered.length, 1, "a cancelled job is never delivered");

  // Delivered work can't be cancelled, and an unknown outcome is final.
  const racing = await submit();
  let release;
  let started;
  const executing = new Promise((resolve) => {
    started = resolve;
  });
  execute = async (invocation) =>
    new Promise((resolve) => {
      release = () =>
        resolve(
          JSON.stringify({
            id: invocation.id,
            ok: false,
            error: "outcome_unknown",
          })
        );
      started();
    });
  const draining = drain();
  await executing;
  assert.equal((await api.cancelJob(racing.jobId)).cancelled, false);
  assert.equal((await api.job(racing.jobId)).status, "running");
  release();
  await draining;
  assert.equal((await api.job(racing.jobId)).status, "outcome_unknown");
  await drain();
  assert.equal(delivered.length, 2, "an unknown outcome is never redelivered");
  const succeed = async (invocation) =>
    JSON.stringify({ id: invocation.id, ok: true, result: "ok" });
  execute = succeed;

  // Queued work follows the connection, not the token that submitted it.
  async function deniesDispatch(change, restore, error) {
    const queued = await submit();
    change(queued);
    const before = delivered.length;
    await drain();
    assert.equal(delivered.length, before, error);
    restore();
    const result = await api.job(queued.jobId);
    assert.equal(result.error, error);
    assert.ok(["failed", "expired"].includes(result.status));
  }
  const runSql =
    (query, ...binds) =>
    () =>
      db.prepare(query).run(...binds);
  await deniesDispatch(
    runSql(
      "UPDATE connections SET status='ended', ended_reason='revoked', ended_at=1 WHERE id=?",
      grant
    ),
    runSql(
      "UPDATE connections SET status='active', ended_reason=NULL, ended_at=NULL WHERE id=?",
      grant
    ),
    "permission_required"
  );
  await deniesDispatch(
    runSql("UPDATE connections SET access_expires_at=1 WHERE id=?", grant),
    runSql("UPDATE connections SET access_expires_at=NULL WHERE id=?", grant),
    "permission_required"
  );
  await deniesDispatch(
    runSql("UPDATE devices SET removed_at=1 WHERE id=?", device),
    runSql("UPDATE devices SET removed_at=NULL WHERE id=?", device),
    "permission_required"
  );
  await deniesDispatch(
    (queued) =>
      jobRows("UPDATE jobs SET expires_at=1 WHERE id=?", queued.jobId),
    () => {},
    "job_expired"
  );
  await deniesDispatch(
    () =>
      setPermissions(
        '{"read": "off", "write": "off", "terminal": "off", "browser": false, "mcp": false}'
      ),
    () => setPermissions(fullAccess),
    "device_operation_not_allowed"
  );
  // The helper receives the folder policy at dispatch, not at submission.
  const folderJob = await submit();
  setPermissions(
    '{"read": "selected","write": "off","terminal":"off","browser":false,"mcp":false}'
  );
  await drain();
  assert.equal(delivered.at(-1).policy.permissions.read, "selected");
  setPermissions(fullAccess);
  assert.equal((await api.job(folderJob.jobId)).status, "completed");

  // A dispatch nothing hears from becomes unknown, never queued again.
  const lost = await submit();
  jobRows(
    "UPDATE jobs SET status='running', dispatched_at=1, updated_at=1 WHERE id=?",
    lost.jobId
  );
  await drain();
  assert.equal((await api.job(lost.jobId)).status, "outcome_unknown");

  // Results past SQLite's row limit go to R2 and leave with the job.
  const spilled = await submit();
  execute = async (invocation) =>
    JSON.stringify({
      id: invocation.id,
      ok: true,
      result: "x".repeat(2_000_000),
    });
  await drain();
  const spillKey = `job-results/${spilled.jobId}`;
  assert.ok(env.BULK.objects.has(spillKey), "a 2 MB result is stored in R2");
  assert.equal(
    (await api.job(spilled.jobId)).reply.result.length,
    2_000_000,
    "the spilled result reads back whole"
  );
  const tooLarge = await submit();
  execute = async (invocation) =>
    JSON.stringify({
      id: invocation.id,
      ok: true,
      result: "x".repeat(6_000_001),
    });
  await drain();
  assert.equal(
    (await api.job(tooLarge.jobId)).reply.error,
    "job_result_too_large"
  );
  jobRows("UPDATE jobs SET retain_until=1 WHERE id=?", spilled.jobId);
  await drain();
  assert.equal(
    env.BULK.objects.has(spillKey),
    false,
    "pruning a job deletes its R2 result"
  );
  await assert.rejects(api.job(spilled.jobId), /job_not_found/);
  await assert.rejects(
    submit({ requestId: requestOf(spilled.jobId) }),
    /duplicate_request_id/,
    "a pruned job's ID stays used"
  );

  // Queued command output is capped like a direct one.
  const noisyTerminal = await api.queue(device, "shell.exec", {
    command: "exit 1",
  });
  execute = async (invocation) =>
    JSON.stringify({
      id: invocation.id,
      ok: true,
      result: {
        status: "completed",
        exitCode: 1,
        signal: null,
        bytesDropped: 23,
        truncated: false,
        stdout: `${"\u001B".repeat(900_000)}error tail`,
        stderr: "",
      },
    });
  await drain();
  for (const result of [
    await api.job(noisyTerminal.jobId),
    await api.waitJob(noisyTerminal.jobId),
  ]) {
    const reply = result.reply.result;
    assert.equal(reply.exitCode, 1, "Cloud cap preserves exit code");
    assert.equal(
      reply.status,
      "completed",
      "Cloud cap preserves terminal status"
    );
    assert.equal(reply.truncated, true, "Cloud cap reports truncation");
    assert.equal(
      reply.bytesDropped,
      23 + 900_010 - Buffer.byteLength(reply.stdout),
      "Cloud cap adds removed output bytes"
    );
    assert.ok(
      reply.stdout.endsWith("error tail"),
      "Cloud cap keeps output tail"
    );
  }

  // Only a reply that proves nothing was delivered puts a job back in the queue.
  const vanished = await submit();
  execute = async (invocation) =>
    JSON.stringify({ id: invocation.id, ok: false, error: "device_offline" });
  await drain();
  assert.equal((await api.job(vanished.jobId)).status, "queued");
  assert.equal(
    jobRows("SELECT args FROM jobs WHERE id=?", vanished.jobId)[0].args,
    JSON.stringify({ path: "/fixture" }),
    "a requeued job keeps its arguments"
  );
  assert.ok(alarm > Date.now() + 20_000, "a refused delivery waits to retry");
  execute = async (invocation) =>
    JSON.stringify({ id: invocation.id, ok: true, result: "reconnected" });
  await drain();
  assert.equal((await api.job(vanished.jobId)).reply.result, "reconnected");

  // A helper admission refusal must reach the drain before any result is stored or acknowledged.
  const busyJob = await api.queue(device, "files.write", {
    path: "/fixture",
    content: "waiting",
  });
  const executeBeforeBusy = broker.executeOperation;
  const socketsBeforeBusy = ctx.getWebSockets;
  const busyFrames = [];
  let helperBusy = true;
  let replyWork;
  const busySocket = {
    deserializeAttachment: () => ({ protocol: helperProtocolVersion }),
    send(frame) {
      const input = JSON.parse(frame);
      busyFrames.push(input);
      if (input.operation) {
        replyWork = broker.webSocketMessage(
          this,
          JSON.stringify({
            id: input.id,
            ok: !helperBusy,
            ...(helperBusy
              ? { error: "device_busy" }
              : { result: { written: true } }),
          })
        );
      }
    },
  };
  ctx.getWebSockets = () => [busySocket];
  broker.executeOperation = async (invocation) =>
    await DeviceConnection.prototype.executeOperation.call(broker, invocation);
  try {
    await drain();
    await replyWork;
    assert.equal(
      (await api.job(busyJob.jobId)).status,
      "queued",
      "a busy helper leaves queued work retryable"
    );
    assert.equal(
      busyFrames.some((frame) => frame.type === "result.delivered"),
      false,
      "undelivered busy replies are never acknowledged"
    );
    helperBusy = false;
    await drain();
    await replyWork;
    assert.equal(
      (await api.job(busyJob.jobId)).status,
      "completed",
      "queued write completes after the helper can admit work"
    );
  } finally {
    broker.executeOperation = executeBeforeBusy;
    ctx.getWebSockets = socketsBeforeBusy;
  }

  // After a reconnect the broker asks about jobs dispatched on the old socket.
  // It never delivers one again.
  const unknown = async (invocation) =>
    JSON.stringify({ id: invocation.id, ok: false, error: "outcome_unknown" });
  const missed = await api.queue(device, "shell.exec", {
    command: "echo never",
  });
  execute = unknown;
  await drain();
  assert.equal((await api.job(missed.jobId)).status, "running");
  jobRows("UPDATE jobs SET dispatched_at=1 WHERE id=?", missed.jobId);
  const onThisSocket = await api.queue(device, "shell.exec", {
    command: "echo new",
  });
  await drain();
  let checked = [];
  const resolveAs = (result) => async (invocation) => {
    checked.push(invocation.args.requestId);
    assert.equal(invocation.operation, "request.resolve");
    return JSON.stringify({ id: invocation.id, ok: true, result });
  };
  execute = resolveAs({ state: "unknown", reason: "not_found" });
  await broker.reconcile(2);
  assert.deepEqual(
    checked,
    [missed.jobId],
    "reconciliation skips commands dispatched on the new socket"
  );
  assert.equal(
    (await api.job(onThisSocket.jobId)).status,
    "running",
    "a new command is not failed by overlapping reconciliation"
  );
  assert.equal((await api.job(missed.jobId)).status, "failed");
  assert.equal(
    (await api.job(missed.jobId)).error,
    "terminal_not_delivered",
    "a command with no helper receipt never started"
  );
  // A failed resolution doesn't skip later jobs, and losing Terminal isn't
  // evidence the command stopped.
  const afterFailure = await api.queue(device, "shell.exec", {
    command: "echo next",
  });
  execute = unknown;
  await drain();
  jobRows(
    "UPDATE jobs SET dispatched_at=1 WHERE id IN (?,?)",
    onThisSocket.jobId,
    afterFailure.jobId
  );
  const originalFailure = new Error("resolution fixture failure");
  const logged = [];
  const savedError = console.error;
  console.error = (...args) => logged.push(args);
  checked = [];
  const permissionRemoved = resolveAs({
    state: "unknown",
    reason: "permission_removed",
  });
  execute = async (invocation) => {
    if (checked.length === 0) {
      checked.push(invocation.args.requestId);
      throw originalFailure;
    }
    return await permissionRemoved(invocation);
  };
  try {
    await broker.reconcile(2);
  } finally {
    console.error = savedError;
  }
  assert.equal(
    checked.length,
    2,
    "a failed resolution does not skip the next job"
  );
  assert.equal(
    logged[0][2],
    originalFailure,
    "reconciliation logs the failure"
  );
  assert.equal(
    (await api.job(onThisSocket.jobId)).status,
    "running",
    "removing Terminal leaves delivered work running"
  );
  jobRows(
    "UPDATE jobs SET status='failed' WHERE id IN (?,?)",
    onThisSocket.jobId,
    afterFailure.jobId
  );
  // Other operations: a recovered reply is stored, anything else is unknown.
  const recoverable = await submit();
  const unrecoverable = await submit();
  jobRows(
    "UPDATE jobs SET status='running', dispatched_at=1, updated_at=? WHERE id IN (?,?)",
    Date.now(),
    recoverable.jobId,
    unrecoverable.jobId
  );
  execute = async (invocation) =>
    JSON.stringify({
      id: invocation.id,
      ok: true,
      result:
        invocation.args.requestId === recoverable.jobId
          ? {
              state: "finished",
              reply: { id: recoverable.jobId, ok: true, result: "recovered" },
            }
          : { state: "unknown", reason: "not_found" },
    });
  const deliveries = () =>
    delivered.filter((call) => call.operation !== "request.resolve").length;
  const deliveriesBeforeReconcile = deliveries();
  await broker.reconcile(2);
  assert.equal((await api.job(recoverable.jobId)).reply.result, "recovered");
  assert.equal((await api.job(unrecoverable.jobId)).status, "outcome_unknown");
  assert.equal(
    deliveries(),
    deliveriesBeforeReconcile,
    "reconciliation never delivers work again"
  );
  // A queued command's reply can arrive on a later socket.
  const recoveredTerminal = await api.queue(device, "shell.exec", {
    command: "echo retained",
  });
  execute = unknown;
  await drain();
  jobRows("UPDATE jobs SET expires_at=1 WHERE id=?", recoveredTerminal.jobId);
  await drain();
  assert.equal(
    (await api.job(recoveredTerminal.jobId)).status,
    "running",
    "a started command outlives its queue deadline"
  );
  const confirmations = [];
  await broker.webSocketMessage(
    {
      send(frame) {
        assert.equal(
          jobRows(
            "SELECT status FROM jobs WHERE id=?",
            recoveredTerminal.jobId
          )[0].status,
          "completed",
          "cloud persists the reply before confirming delivery"
        );
        confirmations.push(JSON.parse(frame));
      },
    },
    JSON.stringify({
      id: recoveredTerminal.jobId,
      ok: true,
      result: { stdout: "retained", exitCode: 0 },
    })
  );
  await settle();
  assert.deepEqual(confirmations, [
    { type: "result.delivered", id: recoveredTerminal.jobId },
  ]);
  assert.equal(
    (await api.job(recoveredTerminal.jobId)).reply.result.stdout,
    "retained"
  );
  execute = succeed;

  // Holds every D1 statement matching `pattern` until `hold` resolves.
  const originalPrepare = env.DB.prepare;
  function holdQuery(pattern, hold) {
    const wrap = (statement) =>
      new Proxy(statement, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (typeof value !== "function") {
            return value;
          }
          if (key === "bind") {
            return (...args) => wrap(value.apply(target, args));
          }
          return async (...args) => {
            await hold();
            return await value.apply(target, args);
          };
        },
      });
    env.DB.prepare = (sql) => {
      const prepared = originalPrepare(sql);
      return pattern.test(sql.replaceAll('"', "")) ? wrap(prepared) : prepared;
    };
    return () => {
      env.DB.prepare = originalPrepare;
    };
  }
  const authorization = /FROM connections (?:INNER )?JOIN devices/i;
  // Cancelling while dispatch authorizes wins: the claim finds it cancelled.
  const cancellationRace = await submit();
  let authorizing;
  const authorizationStarted = new Promise((resolve) => {
    authorizing = resolve;
  });
  let releaseAuthorization;
  const authorizationGate = new Promise((resolve) => {
    releaseAuthorization = resolve;
  });
  const restoreAuthorization = holdQuery(authorization, async () => {
    authorizing();
    await authorizationGate;
  });
  const deliveredBeforeCancel = delivered.length;
  const raceDrain = drain();
  await authorizationStarted;
  assert.equal((await api.cancelJob(cancellationRace.jobId)).cancelled, true);
  releaseAuthorization();
  await raceDrain;
  restoreAuthorization();
  assert.equal(
    delivered.length,
    deliveredBeforeCancel,
    "a job cancelled during authorization is not delivered"
  );
  // A failed authorization read keeps undelivered work queued.
  const databaseFailure = await submit();
  const beforeDatabaseFailure = delivered.length;
  env.DB.prepare = (sql) => {
    if (authorization.test(sql.replaceAll('"', ""))) {
      throw new Error("synthetic transient database failure");
    }
    return originalPrepare(sql);
  };
  try {
    await drain();
  } finally {
    env.DB.prepare = originalPrepare;
  }
  assert.equal(delivered.length, beforeDatabaseFailure);
  assert.equal((await api.job(databaseFailure.jobId)).status, "queued");
  assert.equal(
    jobRows("SELECT args FROM jobs WHERE id=?", databaseFailure.jobId)[0].args,
    JSON.stringify({ path: "/fixture" })
  );
  await drain();
  assert.equal((await api.job(databaseFailure.jobId)).status, "completed");
  assert.equal(delivered.length, beforeDatabaseFailure + 1);
  // Corrupt stored arguments fail once and do not block later jobs.
  const corrupt = await submit();
  jobRows("UPDATE jobs SET args='{broken' WHERE id=?", corrupt.jobId);
  const afterCorrupt = await submit();
  await drain();
  assert.equal((await api.job(corrupt.jobId)).error, "invalid_job");
  assert.equal((await api.job(corrupt.jobId)).status, "failed");
  assert.equal((await api.job(afterCorrupt.jobId)).status, "completed");
  // Later grant renewal does not extend the deadline captured at submission.
  const realNow = Date.now;
  db.prepare("UPDATE connections SET access_expires_at=? WHERE id=?").run(
    realNow() + 60_000,
    grant
  );
  const originalGrant = await submit();
  db.prepare("UPDATE connections SET access_expires_at=NULL WHERE id=?").run(
    grant
  );
  try {
    const advanced = realNow() + 120_000;
    Date.now = () => advanced;
    await drain();
  } finally {
    Date.now = realNow;
  }
  assert.equal((await api.job(originalGrant.jobId)).status, "expired");
  // A deadline that passes during authorization stops the claim.
  const expiresDuringClaim = await submit();
  const restoreExpiry = holdQuery(authorization, async () => {
    Date.now = () => expiresDuringClaim.expiresAt;
  });
  const beforeExpiryDelivery = delivered.length;
  try {
    await drain();
  } finally {
    Date.now = realNow;
    restoreExpiry();
  }
  assert.equal(delivered.length, beforeExpiryDelivery);
  assert.equal((await api.job(expiresDuringClaim.jobId)).status, "expired");
  // A send that fails after the claim is an unknown outcome at once.
  const lostSend = await submit();
  execute = async () => {
    throw new Error("socket closed mid-send");
  };
  await drain();
  execute = succeed;
  assert.equal((await api.job(lostSend.jobId)).status, "outcome_unknown");

  // Accepted OAuth work belongs to the saved connection, across credential renewal.
  const clients = [];
  async function oauthClient(wrapper) {
    const client = new Client({ name: "offline-job-test", version: "1" });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
        fetch,
        requestInit: { headers: { Authorization: `Bearer ${wrapper}` } },
      })
    );
    return client;
  }
  async function call(client, name, args) {
    const result = await client.callTool({ name, arguments: args });
    const data = JSON.parse(result.content[0].text);
    if (result.isError) {
      throw new TypeError(data.error);
    }
    return data;
  }
  const accessWrapper = (agentId, clientId) =>
    oauthTokenFixture(db, agentId, clientId).token;
  const connection = randomUUID();
  const wrapper = accessWrapper(user, connection);
  const mcp = await oauthClient(wrapper);
  const tools = await mcp.listTools();
  // A machine call checks the token and the current policy together, even
  // when the agent omits deviceId. Revocation takes effect on the next POST.
  const prepare = env.DB.prepare.bind(env.DB);
  const reads = [];
  env.DB.prepare = (sql) => {
    if (/^(select|with) /i.test(sql)) {
      reads.push(sql);
    }
    return prepare(sql);
  };
  const ruleIds = [randomUUID(), randomUUID()];
  db.prepare(
    "INSERT INTO device_accounts(device_id, account_id, permissions) VALUES (?, ?, ?)"
  ).run(
    device,
    `subject-${user}`,
    JSON.stringify({ ...JSON.parse(fullAccess), write: "off" })
  );
  for (const [index, id] of ruleIds.entries()) {
    db.prepare(
      "INSERT INTO device_folders(id, device_id, name, path) VALUES (?,?,?,?)"
    ).run(id, device, "fixture", index === 0 ? "/fixture" : "/fixture/private");
    db.prepare(
      "INSERT INTO connection_folders(connection_id,folder_id,mode) VALUES (?,?,?)"
    ).run(grant, id, index === 0 ? "allow" : "block");
  }
  try {
    for (const args of [{ deviceId: device }, {}]) {
      reads.length = 0;
      const reply = await call(mcp, "files_read", {
        ...args,
        path: "/fixture",
      });
      assert.equal(reply.ok, true);
      const { policy } = delivered.at(-1);
      assert.deepEqual(policy.allow, ["/fixture"]);
      assert.deepEqual(policy.block, ["/fixture/private"]);
      assert.equal(policy.permissions.write, "off");
      assert.equal(reads.length, 1, "one primary read for identity and policy");
    }
    await assert.rejects(
      call(mcp, "files_write", {
        action: "write",
        path: "/fixture",
        content: "test",
      }),
      /device_operation_not_allowed/
    );
    // The same statement carries what the machine approved and shared, so a
    // grant past either is refused on its next call.
    const setGrant = (assignment, ...binds) =>
      runSql(
        `UPDATE connections SET ${assignment} WHERE id=?`,
        ...binds,
        grant
      )();
    const readOnce = async () => {
      reads.length = 0;
      try {
        return await call(mcp, "files_read", { path: "/fixture" });
      } finally {
        assert.equal(reads.length, 1);
      }
    };
    const { approved_folders: approvedFolders } = db
      .prepare("SELECT approved_folders FROM connections WHERE id=?")
      .get(grant);
    setGrant(
      "approved_folders=?",
      JSON.stringify({ allow: [], block: ["/elsewhere"] })
    );
    await assert.rejects(readOnce(), /no_computer/);
    setGrant("approved_folders=?, trust_revision=1", approvedFolders);
    runSql(
      "UPDATE device_accounts SET trust_revision=1, shareable_permissions=? WHERE device_id=?",
      fullAccess,
      device
    )();
    await readOnce();
    assert.deepEqual(delivered.at(-1).policy.trust, {
      account: `subject-${user}`,
      revision: 1,
    });
    runSql(
      "UPDATE device_accounts SET trust_revision=2 WHERE device_id=?",
      device
    )();
    await assert.rejects(readOnce(), /no_computer/);
    setGrant("trust_revision=NULL");
    await readOnce();
    reads.length = 0;
    await call(mcp, "terminal", {
      action: "read",
      sessionId: `${device}.${randomUUID()}`,
    });
    assert.equal(reads.length, 1, "a session handle names the machine");
    const normalExecution = execute;
    try {
      execute = async ({ id }) =>
        JSON.stringify({ id, ok: false, error: "outcome_unknown" });
      for (const [args, canResolve] of [
        [{ action: "snapshot" }, false],
        [
          {
            action: "call",
            name: "take_screenshot",
            arguments: { filePath: "image.png" },
          },
          true,
        ],
      ]) {
        const result = await mcp.callTool({ name: "browser", arguments: args });
        const error = JSON.parse(result.content[0].text);
        assert.equal(error.error, "outcome_unknown");
        assert.equal(error.next.includes('"resolve"'), canResolve);
      }
    } finally {
      execute = normalExecution;
    }
    runSql("UPDATE devices SET removed_at=1 WHERE id=?", device)();
    await assert.rejects(
      call(mcp, "files_read", { deviceId: device, path: "/fixture" }),
      /permission_required/
    );
    await assert.rejects(
      call(mcp, "files_read", { path: "/fixture" }),
      /no_computer/
    );
    for (const job of [
      {
        action: "queue",
        tool: "files_read",
        args: { action: "read", path: "/fixture" },
      },
      { action: "resolve", requestId: randomUUID() },
    ]) {
      reads.length = 0;
      await assert.rejects(
        call(mcp, "jobs", { ...job, deviceId: device }),
        /permission_required/
      );
      assert.equal(reads.length, 1, job.action);
    }
  } finally {
    db.prepare("DELETE FROM connection_folders WHERE connection_id=?").run(
      grant
    );
    db.prepare("DELETE FROM device_folders WHERE device_id=?").run(device);
    db.prepare("DELETE FROM device_accounts WHERE device_id=?").run(device);
    runSql("UPDATE devices SET removed_at=NULL WHERE id=?", device)();
    env.DB.prepare = prepare;
  }
  const queueArgs = {
    deviceId: device,
    tool: "files_read",
    args: { action: "read", path: "/fixture" },
  };
  const oauthPending = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  const oauthResult = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  execute = async (invocation) =>
    JSON.stringify({ id: invocation.id, ok: true, result: "oauth result" });
  await call(mcp, "jobs", { action: "cancel", jobId: oauthPending.jobId });
  await drain();
  const refreshed = await oauthClient(accessWrapper(user, connection));
  assert.equal(
    (
      await call(refreshed, "jobs", {
        action: "status",
        jobId: oauthResult.jobId,
      })
    ).reply.result,
    "oauth result"
  );
  const afterRefresh = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  assert.equal(
    (
      await call(refreshed, "jobs", {
        action: "cancel",
        jobId: afterRefresh.jobId,
      })
    ).cancelled,
    true
  );
  assert.equal(
    (await api.job(oauthResult.jobId)).reply.result,
    "oauth result",
    "the agent's REST token reads a job it queued over MCP"
  );
  const listed = await call(mcp, "jobs", { action: "list" });
  assert.ok(
    listed.jobs.some(
      (job) => job.jobId === oauthResult.jobId && job.status === "completed"
    ),
    "jobs list includes the agent's finished jobs"
  );
  // Revoking the submitting token doesn't stop queued work.
  const tokenRevoked = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  db.prepare("UPDATE oauthAccessToken SET revoked=1 WHERE clientId=?").run(
    connection
  );
  await drain();
  db.prepare("UPDATE oauthAccessToken SET revoked=NULL WHERE clientId=?").run(
    connection
  );
  assert.equal(
    (
      await call(refreshed, "jobs", {
        action: "status",
        jobId: tokenRevoked.jobId,
      })
    ).status,
    "completed"
  );
  // Another agent cannot see or cancel the job.
  const wrongUser = await oauthClient(
    accessWrapper(fixtures.agent("someone-else").agentId, connection)
  );
  await assert.rejects(
    call(wrongUser, "jobs", { action: "status", jobId: oauthResult.jobId }),
    /job_not_found/
  );
  await assert.rejects(
    call(wrongUser, "jobs", { action: "cancel", jobId: afterRefresh.jobId }),
    /job_not_found/
  );
  assert.equal(
    (await call(wrongUser, "jobs", { action: "list" })).jobs.length,
    0,
    "jobs list shows only the agent's own jobs"
  );
  const secondDevice = randomUUID();
  db.prepare(
    "INSERT INTO devices(id,name,token_hash,protocol) VALUES (?,'other fixture',?,?)"
  ).run(secondDevice, digest(secondDevice), helperProtocolVersion);
  db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions,approved_permissions) VALUES(?1,?2,?3,'active',0,0,?4,?5,?5)"
  ).run(randomUUID(), user, secondDevice, fullAccess, fullAccess);
  // A normal offline call offers a choice and never creates a job by itself.
  online = false;
  execute = async (input) =>
    JSON.stringify({ id: input.id, ok: false, error: "device_offline" });
  const countJobs = () => jobRows("SELECT COUNT(*) AS n FROM jobs")[0].n;
  const jobsBefore = countJobs();
  const offlineReply = await call(mcp, "files_read", {
    deviceId: device,
    path: "/fixture",
  });
  assert.equal(offlineReply.error, "device_offline");
  assert.equal(countJobs(), jobsBefore);
  // The suggested arguments queue the same call as they stand.
  const suggested = await call(mcp, "jobs", offlineReply.queue);
  assert.equal(countJobs(), jobsBefore + 1);
  const [suggestedJob] = jobRows(
    `SELECT operation, args FROM jobs WHERE id='${suggested.jobId}'`
  );
  assert.equal(suggestedJob.operation, "files.read");
  assert.deepEqual(JSON.parse(suggestedJob.args), { path: "/fixture" });
  await call(mcp, "jobs", { action: "cancel", jobId: suggested.jobId });
  execute = succeed;
  online = true;
  const overnight = await call(mcp, "jobs", {
    action: "queue",
    ...queueArgs,
    expiresInSeconds: 8 * 3600,
  });
  assert.ok(overnight.expiresAt > Date.now() + 7 * 3_600_000);
  assert.ok(
    tools.tools.some(
      (tool) =>
        tool.name === "jobs" && tool.execution.taskSupport === "optional"
    )
  );
  // The task lives in the job store and can be read through a fresh HTTP request.
  const taskRequest = async (method, params) => {
    const response = await fetch("https://fixture.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${wrapper}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method,
        params,
      }),
    });
    assert.equal(response.status, 200);
    const message = await response.json();
    assert.equal(message.error, undefined, JSON.stringify(message));
    return message.result;
  };
  const task = await taskRequest("tools/call", {
    name: "jobs",
    arguments: { action: "wait", jobId: overnight.jobId },
    task: { ttl: 60_000 },
  });
  assert.equal(task.task.taskId, overnight.jobId);
  assert.equal(task.task.status, "working");
  assert.equal(
    (await taskRequest("tasks/get", { taskId: overnight.jobId })).status,
    "working"
  );
  assert.ok(
    (await taskRequest("tasks/list", {})).tasks.some(
      (listedTask) => listedTask.taskId === overnight.jobId
    ),
    "tasks/list includes the waiting job"
  );
  const taskExtensions = { "io.modelcontextprotocol/tasks": {} };
  async function modernTaskRequest(
    method,
    params,
    extensions = taskExtensions,
    expectedError = null
  ) {
    const response = await fetch("https://fixture.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${wrapper}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        "Mcp-Name": params.name ?? params.taskId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": { extensions },
          },
        },
      }),
    });
    const message = await response.json();
    if (expectedError) {
      assert.equal(
        response.status,
        400,
        "Missing task capabilities are rejected before returning task data"
      );
      assert.equal(message.error.code, expectedError);
      return message.error;
    }
    assert.equal(message.error, undefined, JSON.stringify(message));
    return message.result;
  }
  await modernTaskRequest(
    "tasks/get",
    { taskId: overnight.jobId },
    {},
    -32_021
  );
  const modernHandle = await modernTaskRequest("tools/call", {
    name: "jobs",
    arguments: { action: "wait", jobId: overnight.jobId },
  });
  assert.equal(
    modernHandle.resultType,
    "task",
    "Modern clients receive a task only after declaring the extension"
  );
  assert.equal(modernHandle.taskId, overnight.jobId);
  const waitResult = taskRequest("tasks/result", { taskId: overnight.jobId });
  await drain();
  assert.equal(
    JSON.parse((await waitResult).content[0].text).status,
    "completed",
    "a waiting task result returns when the job finishes"
  );
  const modernCompleted = await modernTaskRequest("tasks/get", {
    taskId: overnight.jobId,
  });
  assert.equal(modernCompleted.status, "completed");
  assert.equal(
    JSON.parse(modernCompleted.result.content[0].text).status,
    "completed",
    "Modern task polling includes the final tool result"
  );
  assert.equal(
    (
      await modernTaskRequest(
        "tools/call",
        { name: "jobs", arguments: { action: "wait", jobId: overnight.jobId } },
        {}
      )
    ).resultType,
    "complete",
    "Clients without the task extension receive an ordinary tool result"
  );
  const modernCancellable = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  assert.equal(
    (
      await modernTaskRequest("tasks/cancel", {
        taskId: modernCancellable.jobId,
      })
    ).resultType,
    "complete"
  );
  assert.equal(
    (await modernTaskRequest("tasks/get", { taskId: modernCancellable.jobId }))
      .status,
    "cancelled",
    "Modern cancellation persists across requests"
  );
  const cancellableTask = await call(mcp, "jobs", {
    ...queueArgs,
    action: "queue",
  });
  assert.equal(
    (await taskRequest("tasks/cancel", { taskId: cancellableTask.jobId }))
      .status,
    "cancelled"
  );
  // REST wait wakes when the job finishes, without polling status.
  const waiting = await submit();
  let observedWait;
  const waitObserved = new Promise((resolve) => {
    observedWait = resolve;
  });
  let waitRequests = 0;
  const waiter = new Hither({
    token: credential.token,
    url: "https://fixture.test",
    fetch: async (input, init) => {
      if (String(input).endsWith("/api/jobs/wait")) {
        waitRequests++;
        observedWait();
      }
      assert.ok(!String(input).endsWith("/api/jobs/status"));
      return await fetch(input, init);
    },
  });
  const completedWait = waiter.waitJob(waiting.jobId);
  await waitObserved;
  await drain();
  assert.equal((await completedWait).status, "completed");
  assert.equal(waitRequests, 1, "one wait request returns the finished job");
  await Promise.all(clients.map((client) => client.close()));

  // A full-size payload still queues. Transfers queue on their own, so
  // neither REST nor MCP jobs accept them.
  jobRows("DELETE FROM jobs WHERE status NOT IN ('queued', 'running')");
  const fullFile = await api.queue(device, "files.write", {
    path: "/synthetic",
    content: "x".repeat(1_000_000),
  });
  await api.cancelJob(fullFile.jobId);
  await assert.rejects(
    api.queue(device, "bulk.export", { path: "/synthetic" }),
    /transfer_not_queueable/
  );
  const transferClient = await oauthClient(accessWrapper(user, randomUUID()));
  const refusedTransfer = await transferClient.callTool({
    name: "jobs",
    arguments: {
      action: "queue",
      deviceId: device,
      tool: "transfer",
      args: { action: "download", path: "/synthetic" },
    },
  });
  assert.ok(refusedTransfer.isError);
  assert.match(refusedTransfer.content[0].text, /tool/);
  await transferClient.close();

  // Caps are per computer: 32 active jobs and 64 MiB stored.
  jobRows("DELETE FROM jobs WHERE status NOT IN ('queued', 'running')");
  for (let i = 0; i < 40; i++) {
    const completed = await submit();
    await drain();
    assert.equal((await api.job(completed.jobId)).status, "completed");
  }
  const retained = jobRows("SELECT job_id, reply FROM job_results LIMIT 1")[0];
  jobRows(
    "UPDATE job_results SET reply=zeroblob(?) WHERE job_id=?",
    64 * 1024 * 1024,
    retained.job_id
  );
  await assert.rejects(submit(), /job_storage_full/);
  jobRows(
    "UPDATE job_results SET reply=? WHERE job_id=?",
    retained.reply,
    retained.job_id
  );
  online = false;
  const active = () =>
    jobRows(
      "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"
    )[0].n;
  for (let i = active(); i < 32; i++) {
    await submit();
  }
  await assert.rejects(submit(), /queue_full/, "finished jobs don't count");
  const lastQueued = jobRows(
    "SELECT id FROM jobs WHERE status='queued' ORDER BY submitted_at DESC LIMIT 1"
  )[0].id;
  await assert.rejects(
    submit({ requestId: requestOf(lastQueued) }),
    /duplicate_request_id/,
    "a full queue still refuses a duplicate ID"
  );
  assert.equal(
    (await api.queue(secondDevice, "files.read", { path: "/fixture" })).status,
    "queued",
    "another computer has its own queue"
  );
  // Removing the computer clears its jobs and their R2 results.
  await env.BULK.put(`job-results/${lastQueued}`, "orphan");
  await env.BULK.put(`job-results/${secondDevice}.kept`, "other");
  await broker.clearCalls(device);
  assert.equal(countJobs(), 0);
  assert.equal(env.BULK.objects.has(`job-results/${lastQueued}`), false);
  assert.ok(
    env.BULK.objects.has(`job-results/${secondDevice}.kept`),
    "only the removed computer's results go"
  );
  console.log(
    "PASS: per-computer job store survives restart; dispatch follows the connection; cancel, deadline and send races; reconnect reconciliation never redelivers; R2 spill and pruning; per-computer caps; REST, MCP jobs and tasks; transfers are never jobs"
  );
});
