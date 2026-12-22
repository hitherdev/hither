import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { test } from "vite-plus/test";

import { Hither } from "../../dist/sdk/index.js";
import { oauthTokenFixture } from "../support/oauth-token-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("operation resolution", async () => {
  const { db, env, fetch, DeviceConnection, helperProtocolVersion } =
    await workerFixture();
  const deviceId = randomUUID();
  const grantId = randomUUID();
  const requestId = randomUUID();
  const id = (request) => `${deviceId}.${request}`;
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  db.prepare(
    "INSERT INTO agents(id,kind,name,created_at,expires_at) VALUES('agent','anonymous_oauth','Agent',0,?)"
  ).run(Date.now() + 86_400_000);
  db.prepare(
    "INSERT INTO devices(id,name,token_hash,protocol) VALUES (?,'fixture',?,?)"
  ).run(deviceId, hash("device"), helperProtocolVersion);
  db.prepare(
    'INSERT INTO connections(id,agent_id,device_id,status,created_at,approved_at,requested_permissions,permissions,approved_permissions) VALUES(?,\'agent\',?,\'active\',0,0,\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\',\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\',\'{"read": "all", "write": "all", "terminal": "sandboxed", "browser": true, "mcp": false}\')'
  ).run(grantId, deviceId);
  const { token } = oauthTokenFixture(db, "agent");
  const calls = [];
  let online = true;
  env.DEVICES = {
    getByName: () => ({
      executeOperation: async (call) => {
        calls.push(call);
        if (!online) {
          return JSON.stringify({
            id: call.id,
            ok: false,
            error: "device_offline",
          });
        }
        const result =
          call.args.requestId === id(requestId)
            ? {
                state: "finished",
                reply: { id: requestId, ok: true, result: { bytes: 4 } },
              }
            : { state: "unknown", reason: "not_found" };
        return JSON.stringify({ id: call.id, ok: true, result });
      },
    }),
  };
  const log = env.DEVICES.getByName(deviceId);
  log.reserveCall(id(requestId), "agent", "files.write");
  log.finishCall(id(requestId), "outcome_unknown");
  const client = new Hither({
    url: "https://fixture.test",
    token,
    fetch,
  });
  assert.equal((await client.resolve(deviceId, requestId)).state, "finished");
  assert.equal(
    (await client.resolve(deviceId, requestId)).reply.result.bytes,
    4
  );
  assert.equal(
    log.getCall(id(requestId)).status,
    "completed",
    "a recovered reply settles the call log"
  );
  assert.ok(calls.every((c) => c.operation === "request.resolve"));
  // Resolving a settled request again is a pure read.
  const statements = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => {
    statements.push(sql);
    return prepare(sql);
  };
  await client.resolve(deviceId, requestId);
  env.DB.prepare = prepare;
  assert.ok(statements.length > 0);
  assert.ok(
    statements.every((sql) => !/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)),
    statements.join("\n")
  );
  assert.equal((await client.resolve(deviceId, randomUUID())).state, "unknown");
  online = false;
  assert.equal((await client.resolve(deviceId, requestId)).reason, "offline");
  online = true;
  const readId = randomUUID();
  await client.invoke(
    deviceId,
    "shell.read",
    { sessionId: `${deviceId}.${randomUUID()}` },
    { requestId: readId, deadlineInMs: 1000 }
  );
  assert.equal(
    log.getCall(id(readId)),
    null,
    "unjournaled reads do not create broker call records"
  );
  const delivered = calls.at(-1);
  // Unjournaled reads must not use the caller's ID as the broker key; another
  // caller could pick the same ID and receive this reply.
  assert.notEqual(delivered.id, readId);
  assert.ok(delivered.deadline > Date.now() - 1000);
  assert.ok(delivered.deadline <= Date.now() + 1000);
  // The machine can complete a write even when the Worker never receives
  // the broker's response. Neither a file edit nor stdin may be replayed.
  const previousBroker = env.DEVICES.getByName;
  const completed = new DeviceConnection({ getWebSockets: () => [] }, env);
  const sentOnce = [];
  completed.executeOperation = async ({ id: key }) => {
    sentOnce.push(key);
    return JSON.stringify({ id: key, ok: true, result: {} });
  };
  for (const method of ["runCall", "executeLogged"]) {
    const deliver = completed[method].bind(completed);
    completed[method] = async (...args) => {
      await deliver(...args);
      throw new Error("response lost after dispatch");
    };
  }
  env.DEVICES.getByName = () => completed;
  for (const [operation, args] of [
    ["files.write", { path: "/fixture", content: "hello" }],
    ["shell.write", { sessionId: id(randomUUID()), input: "hello\n" }],
  ]) {
    const key = randomUUID();
    await assert.rejects(
      client.invoke(deviceId, operation, args, { requestId: key }),
      (error) => error.outcomeUnknown && error.requestId === key
    );
    assert.equal(completed.getCall(id(key)).status, "completed");
  }
  assert.equal(sentOnce.length, 2);
  env.DEVICES.getByName = previousBroker;
  db.prepare(
    "INSERT INTO agents(id,kind,name,created_at,expires_at) VALUES('other-agent','anonymous_oauth','Other',0,?)"
  ).run(Date.now() + 60_000);
  const otherJob = randomUUID();
  await log.queueJob({
    id: id(otherJob),
    agentId: "other-agent",
    grantId,
    operation: "files.write",
    args: "{}",
    expiresAt: Date.now() + 60_000,
    origin: null,
  });
  await assert.rejects(
    client.resolve(deviceId, otherJob),
    (e) => e.code === "job_not_found",
    "another agent's job on the same computer is not found"
  );
  await log.clearCalls(deviceId);
  log.reserveCall(id(requestId), "other-agent", "files.write");
  await assert.rejects(
    client.resolve(deviceId, requestId),
    (e) => e.code === "operation_not_found"
  );
  db.prepare(
    "UPDATE connections SET status='ended',ended_reason='revoked',ended_at=? WHERE id=?"
  ).run(Date.now(), grantId);
  await assert.rejects(
    client.resolve(deviceId, requestId),
    (e) => e.code === "permission_required"
  );
  // The broker holds one waiter per ID. A second in-flight call with the same
  // ID is refused instead of taking the first caller's reply.
  const sent = [];
  const socket = {
    deserializeAttachment: () => ({ protocol: helperProtocolVersion }),
    send: (frame) => sent.push(JSON.parse(frame)),
  };
  const broker = new DeviceConnection({ getWebSockets: () => [socket] }, env);
  const firstReply = broker.executeOperation({ id: "same", operation: "x" });
  const second = JSON.parse(
    await broker.executeOperation({ id: "same", operation: "y" })
  );
  assert.equal(second.error, "duplicate_request_id");
  assert.deepEqual(
    sent.map((frame) => frame.operation),
    ["x"]
  );
  await broker.webSocketMessage(
    socket,
    JSON.stringify({ id: "same", ok: true, result: "first" })
  );
  assert.equal(JSON.parse(await firstReply).result, "first");
  const closed = [];
  const revocationFrames = [];
  const deviceBroker = new DeviceConnection(
    {
      getWebSockets: () => [
        {
          send: (frame) => revocationFrames.push(JSON.parse(frame)),
          close: (code, reason) => closed.push({ code, reason }),
        },
      ],
    },
    env
  );
  deviceBroker.revokeDevice();
  assert.equal(revocationFrames[0].type, "sessions.revoke");
  assert.deepEqual(closed, [{ code: 4003, reason: "device_revoked" }]);
  console.log(
    "resolution ownership, conditional D1 recovery, no read-path writes and delivery deadlines passed"
  );
});
