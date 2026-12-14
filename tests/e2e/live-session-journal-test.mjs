import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once, on, EventEmitter } from "node:events";
import { watch } from "node:fs";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { WebSocketServer, WebSocket } from "ws";

import { Hither } from "../../dist/sdk/index.js";
import { helperExecutable } from "../support/helper.mjs";
import { oauthAgent } from "../support/live-agent.mjs";
import { recordLocalApprovals } from "../support/local-approvals.mjs";
import { textPdf } from "../support/pdf.mjs";

const url = process.env.HITHER_TEST_URL;
const persisted = process.env.HITHER_TEST_STATE;
if (
  !url ||
  new URL(url).hostname !== "127.0.0.1" ||
  !persisted?.startsWith(join(tmpdir(), "hither-integration-"))
) {
  throw new Error("isolated local integration state required");
}
const state = await mkdtemp(join(tmpdir(), "hither-session-live-"));
// File tools never open the helper's state folder, so test files sit beside it.
const files = `${state}-files`;
await mkdir(files);
const progress = new EventEmitter();
const watcher = watch(state, { recursive: true }, () =>
  progress.emit("changed")
);
let daemon;
let dropId;
let dropNextWrite = false;
const peers = new Set();
const deliveredAt = new Map();
async function forward(req, res) {
  try {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const response = await fetch(url + req.url, {
      method: req.method,
      headers: {
        authorization: req.headers.authorization ?? "",
        "content-type": "application/json",
      },
      ...(req.method === "GET" ? {} : { body: Buffer.concat(chunks) }),
    });
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(502);
    res.end(JSON.stringify({ error: error.message }));
  }
}
const proxy = createServer((req, res) => {
  void forward(req, res);
});
const wss = new WebSocketServer({ noServer: true });
proxy.on("upgrade", (req, socket, head) => {
  const upstream = new WebSocket(url.replace(/^http/, "ws") + req.url, {
    headers: {
      authorization: req.headers.authorization,
      "X-Hither-Protocol": req.headers["x-hither-protocol"],
    },
  });
  peers.add(upstream);
  upstream.once("error", () => socket.destroy());
  upstream.once("open", () => {
    wss.handleUpgrade(req, socket, head, (downstream) => {
      peers.add(downstream);
      upstream.on("message", (data) => {
        const call = JSON.parse(data.toString());
        if (dropNextWrite && call.operation === "files.write") {
          dropId = call.id;
          dropNextWrite = false;
        }
        if (call.operation) {
          deliveredAt.set(call.id, performance.now());
        }
        progress.emit("changed");
        if (downstream.readyState === WebSocket.OPEN) {
          downstream.send(data.toString());
          if (JSON.parse(data.toString()).operation === "files.search") {
            progress.emit("search-delivered");
          }
        }
      });
      downstream.on("message", (data) => {
        const reply = JSON.parse(data.toString());
        if (reply.progress) {
          progress.emit("operation-progress", {
            id: reply.id,
            age:
              performance.now() -
              (deliveredAt.get(reply.id) ?? performance.now()),
          });
        } else {
          deliveredAt.delete(reply.id);
        }
        progress.emit("changed");
        if (JSON.parse(data.toString()).id === dropId) {
          dropId = undefined;
          upstream.terminate();
          downstream.close();
          return;
        }
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(data.toString());
        }
      });
      upstream.on("close", () => {
        downstream.close();
      });
      downstream.on("close", () => {
        upstream.close();
      });
    });
  });
});
async function post(path, token, data) {
  const response = await fetch(url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token
        ? { authorization: `Bearer ${token}` }
        : { "X-Admin-Token": "local-agent-test-admin" }),
    },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}
async function until(action, predicate, label, timeoutMs = 15_000) {
  const deadline = AbortSignal.timeout(timeoutMs);
  for (;;) {
    const controller = new AbortController();
    const changed = once(progress, "changed", {
      signal: AbortSignal.any([deadline, controller.signal]),
    })
      .then(() => true)
      .catch(() => false);
    try {
      const result = await action();
      if (predicate(result)) {
        return result;
      }
      if (!(await changed)) {
        throw new Error(label);
      }
    } catch (error) {
      if (deadline.aborted) {
        throw new Error(label, { cause: error });
      }
      throw error;
    } finally {
      controller.abort();
      await changed;
    }
  }
}

try {
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const { token: agentToken } = await oauthAgent(url, "", "Sessions fixture");
  const pending = await post("/api/connect/request", agentToken, {});
  const human = new URLSearchParams(
    new URL(pending.setupUrl).hash.slice(1)
  ).get("key");
  const pairing = await post("/api/connect/view", human, {});
  const token = randomBytes(32).toString("hex");
  const device = await post("/api/devices/register", null, {
    code: pairing.code,
    name: "session-test",
    deviceToken: token,
  });
  await recordLocalApprovals(url, token, state);
  const remote = new Hither({ url, token: agentToken });
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({
      url: `http://127.0.0.1:${proxy.address().port}`,
      deviceId: device.deviceId,
      token,
      name: "session-test",
    }),
    { mode: 0o600 }
  );
  daemon = spawn(helperExecutable, ["run"], {
    env: {
      ...process.env,
      HITHER_STATE_DIR: state,
      HITHER_NO_TRAY: "1",
      HITHER_TEST_FILE_ACCESS: "1",
    },
    stdio: "ignore",
  });
  await until(
    async () => remote.devices(),
    (rows) => rows.some((d) => d.id === device.deviceId && d.online),
    "helper did not connect"
  );
  const call = async (op, args) => remote.invoke(device.deviceId, op, args);
  const { sessionId } = await call("shell.start", {
    command: "read answer; printf 'answer:%s' \"$answer\"",
  });
  const waiting = call("shell.read", { sessionId, waitMs: 2000 });
  await call("shell.write", { sessionId, input: "hello\n" });
  assert.equal((await waiting).data, "answer:hello");
  const running = await call("shell.start", { command: "sleep 60" });
  await call("shell.kill", { sessionId: running.sessionId });
  await until(
    async () => call("shell.status", { sessionId: running.sessionId }),
    (s) => s.status === "killed",
    "kill did not stop session"
  );
  const cliEnv = { ...process.env, HITHER_STATE_DIR: state };
  const listLocalSessions = () =>
    JSON.parse(
      execFileSync(helperExecutable, ["sessions", "list"], {
        env: cliEnv,
        encoding: "utf-8",
        timeout: 6000,
      })
    );
  const cliSession = await call("shell.start", { command: "sleep 60" });
  assert.ok(
    listLocalSessions().sessions.some(
      (s) => s.id === cliSession.sessionId && s.command === "sleep 60"
    )
  );
  execFileSync(helperExecutable, ["sessions", "kill", cliSession.sessionId], {
    env: cliEnv,
    stdio: "pipe",
  });
  await until(
    async () => call("shell.status", { sessionId: cliSession.sessionId }),
    (s) => s.status === "killed",
    "CLI kill did not stop session"
  );
  if (process.platform !== "win32") {
    daemon.kill("SIGSTOP");
    try {
      assert.throws(
        listLocalSessions,
        (error) => error.status === 1 && error.signal === null
      );
    } finally {
      daemon.kill("SIGCONT");
    }
  }
  const fastExec = await call("shell.exec", { command: "printf fast" });
  assert.equal(fastExec.status, "completed", "fast exec returns its result");
  assert.equal(fastExec.stdout, "fast");
  assert.equal(fastExec.exitCode, 0);
  assert.equal(
    fastExec.waitingForInput,
    false,
    "finished exec is not waiting for input"
  );
  assert.deepEqual(
    Object.keys(fastExec)
      .filter((key) => key !== "sandbox")
      .toSorted(),
    [
      "status",
      "exitCode",
      "stdout",
      "stderr",
      "sessionId",
      "cursor",
      "bytesDropped",
      "signal",
      "truncated",
      "waitingForInput",
    ].toSorted(),
    "exec returns one canonical set of fields"
  );
  assert.ok(fastExec.sessionId, "finished exec retains a session handle");
  const killedExec = await call("shell.exec", {
    command: "read value",
    timeoutMs: 1000,
  });
  assert.equal(
    killedExec.status,
    "killed",
    "an exec its timeoutMs stopped reports killed, as queued exec does"
  );
  assert.equal(
    killedExec.exitCode,
    137,
    "an exec killed by SIGKILL reports its numeric exit code"
  );
  const initialRequestId = crypto.randomUUID();
  const initialExec = remote.invoke(
    device.deviceId,
    "shell.exec",
    {
      command: "read value; printf '%s' \"$value\"",
      yieldMs: 20_000,
    },
    { requestId: initialRequestId }
  );
  const initialResolution = await until(
    async () => remote.resolve(device.deviceId, initialRequestId),
    (r) => r.state === "running" && Boolean(r.reply?.result?.sessionId),
    "initial exec wait did not journal its session handle"
  );
  await call("shell.write", {
    sessionId: initialResolution.reply.result.sessionId,
    input: "initial\n",
  });
  assert.equal((await initialExec).stdout, "initial");
  const execRequestId = crypto.randomUUID();
  const slowExec = await remote.invoke(
    device.deviceId,
    "shell.exec",
    {
      command: "read value; printf '%s' \"$value\"",
      yieldMs: 0,
    },
    { requestId: execRequestId }
  );
  assert.equal(
    slowExec.status,
    "running",
    "waiting exec returns a running handle"
  );
  assert.ok(slowExec.sessionId);
  const execResolution = await remote.resolve(device.deviceId, execRequestId);
  assert.equal(
    execResolution.reply.result.sessionId,
    slowExec.sessionId,
    "resolution recovers the existing exec session"
  );
  const written = await call("shell.write", {
    sessionId: slowExec.sessionId,
    input: "finished\n",
  });
  const execOutput = await until(
    async () =>
      call("shell.read", { sessionId: slowExec.sessionId, waitMs: 1000 }),
    (result) => result.status !== "running",
    "exec session did not finish after input"
  );
  assert.equal(written.stdout + execOutput.data, "finished");
  assert.deepEqual(
    [execOutput.status, execOutput.exitCode],
    ["completed", 0],
    "a finished session reports completed with its exit code"
  );
  console.log(
    "PASS: fast exec returns a result; slow exec yields a recoverable session and finishes through read/write"
  );
  // File tools never open the state folder, so gated paths sit beside it.
  const slowRoot = `${state}-slow-paths`;
  await mkdir(slowRoot);
  const slowPath = join(slowRoot, "slow.txt");
  await writeFile(slowPath, "slow file completed");
  await writeFile(`${slowPath}.blocked`, "test gate");
  // Subscribe before delivery so even a heartbeat received during the call is retained.
  const liveProgress = on(progress, "operation-progress", {
    signal: AbortSignal.timeout(180_000),
  });
  const slowFile = await call("files.read", { path: slowPath });
  assert.equal(
    slowFile.status,
    "running",
    "slow live file operation returns a job handle"
  );
  assert.ok(slowFile.jobId);
  assert.equal((await remote.job(slowFile.jobId)).status, "running");
  const queuedExec = await remote.queue(device.deviceId, "shell.exec", {
    command: "read value; printf '%s' \"$value\"",
  });
  await until(
    async () => listLocalSessions(),
    (result) =>
      result.sessions.some((s) => s.id === queuedExec.jobId && s.running),
    "queued Terminal command did not start"
  );
  try {
    // Prove the specific condition: this call is still alive after the former
    // 60-second deadline. Counting eight timer ticks also constrained scheduling.
    for await (const [report] of liveProgress) {
      assert.notEqual(
        report.id,
        queuedExec.jobId,
        "queued exec sent a progress heartbeat"
      );
      if (report.id === slowFile.jobId && report.age >= 70_000) {
        break;
      }
    }
    assert.equal(
      (await remote.job(slowFile.jobId)).status,
      "running",
      "A heartbeat beyond the former timeout keeps the same job running"
    );
  } finally {
    await liveProgress.return();
  }
  assert.ok(performance.now() - deliveredAt.get(queuedExec.jobId) > 10_000);
  await call("shell.write", {
    sessionId: queuedExec.jobId,
    input: "finished\n",
  });
  const terminalJob = await remote.waitJob(queuedExec.jobId, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(terminalJob.reply.result.stdout, "finished");
  await rm(`${slowPath}.blocked`);
  const finishedFile = await remote.waitJob(slowFile.jobId, {
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(finishedFile.status, "completed");
  assert.equal(finishedFile.reply.result.content, "slow file completed");
  console.log(
    "PASS: a slow live file operation yields a job handle and its helper result completes that job"
  );
  const mcp = new Client({ name: "job-media-test", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
    })
  );
  try {
    const searchRoot = join(files, "concurrent-search");
    await mkdir(searchRoot);
    for (let batch = 0; batch < 30; batch++) {
      await Promise.all(
        Array.from({ length: 100 }, async (_, index) =>
          writeFile(join(searchRoot, `${batch}-${index}.txt`), "a".repeat(4000))
        )
      );
    }
    const smallPath = join(files, "concurrent-small.txt");
    await writeFile(smallPath, "b".repeat(400));
    const delivered = once(progress, "search-delivered", {
      signal: AbortSignal.timeout(10_000),
    });
    let searchFinished = false;
    const searching = mcp
      .callTool({
        name: "files_read",
        arguments: {
          action: "search",
          path: searchRoot,
          query: "absent",
        },
      })
      .finally(() => {
        searchFinished = true;
      });
    try {
      await delivered;
      assert.equal(
        searchFinished,
        false,
        "large search is in flight before the concurrent read"
      );
      const started = performance.now();
      const reading = await mcp.callTool({
        name: "files_read",
        arguments: { action: "read", path: smallPath },
      });
      const response = JSON.parse(reading.content[0].text);
      assert.equal(
        response.result?.content,
        "b".repeat(400),
        "concurrent read returns its contents directly rather than a job handle"
      );
      assert.ok(
        performance.now() - started < 2000,
        "small read during search finishes well within the five-second window"
      );
      assert.equal(
        searchFinished,
        false,
        "read completes while the large search remains in flight"
      );
    } finally {
      const searchReply = await searching;
      assert.notEqual(searchReply.isError, true, "concurrent search succeeds");
      const value = JSON.parse(searchReply.content[0].text);
      const searchResult = value.jobId
        ? (await remote.waitJob(value.jobId)).reply.result
        : value.result;
      assert.ok(
        searchResult.scannedBytes > 0,
        "concurrent search actually scans the synthetic files"
      );
      await rm(searchRoot, { recursive: true });
    }
    console.log(
      "PASS: one agent's large search allows a concurrent small read to return directly within two seconds"
    );

    for (const [name, bytes, kind] of [
      ["image.png", Buffer.from("89504e470d0a1a0a", "hex"), "image"],
      [
        "document.pdf",
        Buffer.concat([
          textPdf("Delayed PDF text"),
          Buffer.alloc(2_000_000, 32),
        ]),
        "resource",
      ],
    ]) {
      const path = join(slowRoot, name);
      await writeFile(path, bytes);
      const fast = await mcp.callTool({
        name: "files_read",
        arguments: { action: "read", path },
      });
      assert.equal(
        fast.content.at(-1).type,
        kind,
        "media completing inside the initial wait is native content"
      );
      await writeFile(`${path}.blocked`, "test gate");
      const pending = await mcp.callTool({
        name: "files_read",
        arguments: { action: "read", path },
      });
      const pendingReply = JSON.parse(pending.content[0].text);
      assert.equal(
        pendingReply.deviceId,
        device.deviceId,
        "job handle identifies its computer"
      );
      assert.ok(pendingReply.requestId, "job handle identifies its request");
      const handle = pendingReply.result;
      assert.ok(
        handle.jobId,
        "omitted deviceId resolves before auto-elevating media to a job"
      );
      await rm(`${path}.blocked`);
      const result = await mcp.callTool({
        name: "jobs",
        arguments: { action: "wait", jobId: handle.jobId },
      });
      assert.equal(
        result.content.at(-1).type,
        kind,
        "resolved media job returns native MCP content"
      );
      const media = result.content.at(-1);
      assert.equal(
        kind === "image" ? media.data : media.resource.blob,
        bytes.toString("base64"),
        "job media preserves the original bytes"
      );
      if (kind === "resource") {
        assert.match(
          result.content[1].text,
          /Delayed PDF text/,
          "resolved PDF job includes extracted text"
        );
      }
    }
  } finally {
    await mcp.close();
  }
  console.log(
    "PASS: omitted deviceId resolves auto-elevated image/PDF reads; immediate and job results return native media"
  );
  const protectedRoot = `${state}-protected-paths`;
  await mkdir(protectedRoot);
  const blockedPath = join(protectedRoot, "Documents.txt");
  await writeFile(blockedPath, "after local approval");
  await writeFile(`${blockedPath}.blocked`, "test gate");
  const blockedCall = await call("files.read", {
    path: `~/${relative(homedir(), blockedPath)}`,
  });
  assert.equal(
    blockedCall.status,
    "waiting_on_person",
    "blocked protected open returns a pending reason"
  );
  assert.equal(blockedCall.reason, "macos_protected_path_heuristic");
  assert.equal(blockedCall.path, blockedPath);
  assert.ok(blockedCall.jobId);
  const blockedJob = await remote.job(blockedCall.jobId);
  assert.equal(blockedJob.status, "waiting_on_person");
  assert.equal(blockedJob.progress.path, blockedPath);
  await rm(`${blockedPath}.blocked`);
  const completedFile = await remote.waitJob(blockedCall.jobId, {
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(
    completedFile.status,
    "completed",
    "helper final result completes the pending job"
  );
  assert.equal(completedFile.reply.result.content, "after local approval");
  assert.equal(
    completedFile.progress,
    undefined,
    "local waiting state clears on completion"
  );
  console.log(
    "PASS: a protected-path open yields waiting_on_person with a heuristic reason and path; releasing it completes the existing job"
  );
  const recoveryClient = new Client({ name: "recovery-test", version: "1" });
  await recoveryClient.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
    })
  );
  try {
    dropNextWrite = true;
    const lost = await recoveryClient.callTool({
      name: "files_write",
      arguments: {
        action: "write",
        path: join(files, "mcp-once"),
        content: "once",
      },
    });
    assert.equal(lost.isError, true, "lost delivered reply is an MCP error");
    const error = JSON.parse(lost.content[0].text);
    assert.equal(
      error.error,
      "outcome_unknown",
      "lost reply reports uncertainty"
    );
    assert.equal(
      error.deviceId,
      device.deviceId,
      "error identifies the selected computer"
    );
    assert.ok(error.requestId, "error preserves the generated request id");
    assert.match(
      error.next,
      new RegExp(error.requestId),
      "hint names the exact request"
    );
    const resolved = await until(
      async () => {
        const reply = await recoveryClient.callTool({
          name: "jobs",
          arguments: { action: "resolve", requestId: error.requestId },
        });
        return JSON.parse(reply.content[0].text);
      },
      (reply) => reply.state === "finished",
      "MCP resolution without a computer id did not recover the journal result"
    );
    assert.equal(
      resolved.reply.ok,
      true,
      "resolution returns the original successful result"
    );
    assert.equal(await readFile(join(files, "mcp-once"), "utf-8"), "once");
    console.log(
      "PASS: MCP uncertainty preserves generated request and computer ids and resolves with only the returned request id"
    );
  } finally {
    await recoveryClient.close();
  }
  const requestId = crypto.randomUUID();
  // The helper sees the call ID, `<deviceId>.<requestId>`.
  dropId = `${device.deviceId}.${requestId}`;
  await assert.rejects(
    remote.invoke(
      device.deviceId,
      "files.write",
      { path: join(files, "once"), content: "completed before disconnect" },
      { requestId }
    ),
    (error) => error.code === "outcome_unknown"
  );
  const recovered = await until(
    async () => await remote.resolve(device.deviceId, requestId),
    (r) => r.state === "finished",
    "journal result was not recovered"
  );
  assert.equal(recovered.reply.ok, true);
  assert.equal(
    await readFile(join(files, "once"), "utf-8"),
    "completed before disconnect"
  );
  await assert.rejects(
    remote.invoke(
      device.deviceId,
      "files.write",
      { path: join(files, "once"), content: "must not run" },
      { requestId }
    ),
    (e) => e.code === "duplicate_request_id"
  );
  const active = await call("shell.start", { command: "sleep 60" });
  const grants = await post("/api/device/connections", token, {});
  await post("/api/device/connections/revoke", token, {
    grantId: grants.connections[0].grantId,
  });
  await until(
    async () => listLocalSessions(),
    (snapshot) =>
      snapshot.sessions.some((s) => s.id === active.sessionId && !s.running),
    "revoke did not kill session"
  );
  const configPath = join(state, "device.json");
  const config = JSON.parse(await readFile(configPath, "utf-8"));
  const replacement = join(state, "device.new.json");
  await writeFile(replacement, JSON.stringify({ ...config, token: "invalid" }));
  const peer = [...wss.clients].find(
    (socket) => socket.readyState === WebSocket.OPEN
  );
  assert.ok(peer, "helper socket is open before replacing config");
  const disconnected = once(peer, "close", {
    signal: AbortSignal.timeout(5000),
  });
  await rename(replacement, configPath);
  await disconnected;
  assert.equal(listLocalSessions().pid, daemon.pid);
  const stopped = once(daemon, "exit");
  const localEndpoint = JSON.parse(
    await readFile(join(state, "local-control.json"), "utf-8")
  );
  const quitReply = await new Promise((resolve, reject) => {
    const socket = createConnection({
      host: "127.0.0.1",
      port: localEndpoint.port,
    });
    let reply = "";
    socket.once("connect", () =>
      socket.end(
        JSON.stringify({
          key: localEndpoint.key,
          operation: "helper.quit",
          input: {},
        })
      )
    );
    socket.on("data", (chunk) => {
      reply += chunk;
    });
    socket.once("end", () => {
      try {
        resolve(JSON.parse(reply));
      } catch (error) {
        reject(error);
      }
    });
    socket.once("error", reject);
  });
  assert.deepEqual(quitReply, { ok: true, result: { accepted: true } });
  assert.deepEqual(
    await stopped,
    [0, null],
    "Quit acknowledges before the helper exits successfully"
  );
  daemon = undefined;
  assert.throws(
    listLocalSessions,
    (error) => error.status === 1 && error.signal === null
  );
  console.log(
    "PASS: real Worker + daemon session input/wait/kill/revoke; lost WebSocket reply resolved without replay"
  );
} finally {
  watcher.close();
  if (daemon) {
    daemon.kill();
    await once(daemon, "exit");
  }
  for (const peer of peers) {
    peer.terminate();
  }
  wss.close();
  proxy.closeAllConnections();
  await new Promise((resolve) => proxy.close(resolve));
  await rm(state, { recursive: true, force: true });
  await rm(`${state}-slow-paths`, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
  await rm(`${state}-protected-paths`, { recursive: true, force: true });
}
