import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { watch } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { WebSocket } from "ws";

import { Hither } from "../../dist/sdk/index.js";
import { helperExecutable } from "../support/helper.mjs";
import { oauthAgent, waitForOutput } from "../support/live-agent.mjs";
import { recordLocalApprovals } from "../support/local-approvals.mjs";
import { officeZip } from "../support/office-fixtures.mjs";
import { textPdf } from "../support/pdf.mjs";

const url = process.env.HITHER_TEST_URL ?? "http://127.0.0.1:8840";
const local = ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
if (!local) {
  throw new Error("Use the isolated local integration Worker.");
}
const directory = await mkdtemp(join(tmpdir(), "hither-agent-live-"));
// File tools never open the helper's state folder, so the test's files sit
// beside it in `directory`.
const helperState = join(directory, "state");
await mkdir(helperState);
let daemon;
const mcp = new Client({ name: "live-test", version: "1" });
const post = async (path, token, data, extra = {}) => {
  const response = await fetch(`${url}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...extra,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });
  const reply = await response.json();
  if (!response.ok) {
    throw new Error(`${path}: ${reply.error}`);
  }
  return reply;
};
try {
  const deviceToken = randomBytes(32).toString("hex");
  async function approve(existingDevice, permissions) {
    const { token } = await oauthAgent(url, "", "Local integration");
    const pending = await post("/api/connect/request", token, {});
    const human = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await post("/api/connect/view", human, {});
    assert.equal(
      view.expiresAt,
      pending.expiresAt,
      "A pending temporary connection shows the setup deadline"
    );
    assert.ok(
      view.accessExpiresAt > view.expiresAt,
      "The setup view also shows the later access deadline"
    );
    if (permissions) {
      await post("/api/connect/permissions", human, {
        ...permissions,
      });
    }
    const computer = existingDevice
      ? await post("/api/devices/grant", deviceToken, { code: view.code })
      : await post("/api/devices/register", null, {
          code: view.code,
          name: "local-test-daemon",
          deviceToken,
        });
    await recordLocalApprovals(url, deviceToken, helperState);
    const active = await post("/api/connect/view", human, {});
    assert.equal(
      active.expiresAt,
      view.accessExpiresAt,
      "Approval keeps the planned access deadline and uses it for active status"
    );
    return {
      token,
      human,
      deviceId: computer.deviceId,
      connectionId: pending.connectionId,
      accessExpiresAt: view.accessExpiresAt,
    };
  }
  const localSql = (command) => {
    if (!local || !process.env.HITHER_TEST_STATE) {
      return null;
    }
    const output = execFileSync(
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
        "--json",
        "--command",
        command,
      ],
      { encoding: "utf-8" }
    );
    return JSON.parse(output)[0].results;
  };
  const retiredOperationTableCount = () =>
    localSql(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='operations'"
    )?.[0].n ?? null;
  const initialRetiredTables = retiredOperationTableCount();
  const credential = await approve(false);

  const emailDenied = await fetch(`${url}/api/connect/email`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credential.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ setupUrl: `${url}/setup#key=synthetic` }),
  });
  assert.equal(
    emailDenied.status,
    403,
    "Anonymous OAuth agents cannot email setup links"
  );
  assert.equal((await emailDenied.json()).error, "email_requires_account");
  console.log("PASS: anonymous agent setup email is refused");
  const device = { deviceId: credential.deviceId };
  const remote = new Hither({ url, token: credential.token });
  await writeFile(
    join(helperState, "device.json"),
    JSON.stringify({
      url,
      deviceId: device.deviceId,
      token: deviceToken,
      name: "local-test-daemon",
    }),
    { mode: 0o600 }
  );
  let reconnect;
  if (local && process.env.HITHER_TEST_STATE) {
    reconnect = await prepareReconnect(deviceToken, device.deviceId);
  }
  let cancelledQueue;
  let queued;
  let ordered;
  let queuedApi;
  if (local) {
    const queueCredential = credential;
    queuedApi = new Hither({ url, token: queueCredential.token });
    queued = await queuedApi.queue(device.deviceId, "files.write", {
      path: join(directory, "offline-queued.txt"),
      content: "queued before helper connected",
    });
    assert.equal(queued.computerState, "offline");
    ordered = [];
    for (const content of ["first", "second", "third"]) {
      ordered.push(
        await queuedApi.queue(device.deviceId, "files.write", {
          path: join(directory, "offline-order.txt"),
          content,
        })
      );
    }
    cancelledQueue = await queuedApi.queue(device.deviceId, "files.write", {
      path: join(directory, "cancelled-queue.txt"),
      content: "must not execute",
    });
    assert.equal(
      (await queuedApi.cancelJob(cancelledQueue.jobId)).cancelled,
      true
    );
  }
  if (local) {
    const call = async () =>
      fetch(`${url}/api/invoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${credential.token}`,
        },
        body: JSON.stringify({
          deviceId: device.deviceId,
          operation: "files.stat",
          args: { path: "~" },
          requestId: randomBytes(16).toString("hex"),
        }),
      });
    assert.equal(
      (await (await call()).json()).error,
      "device_offline",
      "Never connected computers follow the offline path"
    );
    const old = new WebSocket(
      `${url.replace(/^http/, "ws")}/api/device/connect`,
      {
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          "X-Hither-Protocol": "1",
        },
      }
    );
    const notice = once(old, "message", {
      signal: AbortSignal.timeout(15_000),
    });
    await once(old, "open");
    const [frame] = await notice;
    assert.deepEqual(
      JSON.parse(frame.toString()),
      { type: "helper.update_required" },
      "connected old helpers receive an immediate update request"
    );
    const outdated = await (await call()).json();
    assert.match(
      outdated.next,
      /setup/,
      "The upgrade refusal tells the agent to have setup run again"
    );
    assert.equal(
      outdated.error,
      "helper_upgrade_required",
      "Connected old helpers require an update"
    );
    const listing = await fetch(`${url}/api/devices`, {
      headers: { Authorization: `Bearer ${credential.token}` },
    });
    assert.equal((await listing.json()).devices[0].updateRequired, true);
    assert.equal(
      (await queuedApi.job(queued.jobId)).status,
      "queued",
      "Old helper cannot dispatch queued work"
    );
    old.close();
    await once(old, "close");
    console.log(
      "PASS: connected old helper receives update notice while queued work waits"
    );
    console.log(
      "PASS: readiness distinguishes offline and old helpers and preserves queued work"
    );
  }
  daemon = spawn(helperExecutable, ["run"], {
    env: helperEnv(helperState),
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForOutput(daemon, /Connected /);
  if (
    local &&
    process.env.HITHER_TEST_STATE &&
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  ) {
    const fixtureSql = (command) =>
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
          command,
        ],
        { stdio: "pipe" }
      );
    // Synthetic lasting approval exercises dispatch without granting real desktop access.
    fixtureSql(
      `UPDATE connections SET access_expires_at=NULL, permissions=json_set(permissions,'$.desktop',json('true')), approved_permissions=json_set(permissions,'$.desktop',json('true')) WHERE id='${credential.connectionId}'`
    );
    await recordLocalApprovals(url, deviceToken, helperState);
    try {
      await assert.rejects(
        remote.invoke(device.deviceId, "desktop.call", { name: "tools/list" }),
        /desktop_graphical_session_required/,
        "A permitted desktop call reaches the helper and reports the missing graphical session"
      );
    } finally {
      fixtureSql(
        `UPDATE connections SET access_expires_at=${credential.accessExpiresAt}, permissions=json_set(permissions,'$.desktop',json('false')), approved_permissions=json_set(permissions,'$.desktop',json('false')) WHERE id='${credential.connectionId}'`
      );
      await recordLocalApprovals(url, deviceToken, helperState);
    }
    console.log(
      "PASS: desktop call reaches the helper and reports a missing graphical session"
    );
  }

  if (local) {
    await queuedTerminalResults(remote, device.deviceId, helperState, daemon);
  }
  if (queuedApi) {
    const updates = [];
    const completed = await queuedApi.waitJob(queued.jobId, {
      signal: AbortSignal.timeout(20_000),
      onUpdate: (job) => updates.push(job.status),
    });
    assert.equal(completed.status, "completed");
    assert.equal(
      await readFile(join(directory, "offline-queued.txt"), "utf-8"),
      "queued before helper connected"
    );
    assert.equal(
      (await queuedApi.job(cancelledQueue.jobId)).status,
      "cancelled"
    );
    await assert.rejects(readFile(join(directory, "cancelled-queue.txt")), {
      code: "ENOENT",
    });
    assert.ok(updates.includes("completed"));
    const finished = [];
    for (const job of ordered) {
      finished.push(
        await queuedApi.waitJob(job.jobId, {
          signal: AbortSignal.timeout(20_000),
        })
      );
    }
    assert.deepEqual(
      finished.map((job) => job.status),
      ["completed", "completed", "completed"]
    );
    assert.equal(
      await readFile(join(directory, "offline-order.txt"), "utf-8"),
      "third",
      "the last submitted write ran last"
    );
    assert.ok(
      finished.every(
        (job, index) =>
          index === 0 || job.updatedAt >= finished[index - 1].updatedAt
      ),
      "queued jobs finish in submission order"
    );
    console.log(
      "PASS: work queued while offline runs once the helper connects, in submission order, and cancelled work never runs"
    );
  }
  if (reconnect) {
    await reconnect.verify();
  }
  const computer = await remote.device(device.deviceId);
  const requestId = crypto.randomUUID();
  const loggedCall = {
    deviceId: device.deviceId,
    requestId,
    operation: "files.write",
    args: { path: join(directory, "call-log.txt"), content: "logged" },
  };
  await post("/api/invoke", credential.token, loggedCall);
  await assert.rejects(
    post("/api/invoke", credential.token, loggedCall),
    /duplicate_request_id/
  );
  await assert.rejects(
    post("/api/jobs", credential.token, loggedCall),
    /duplicate_request_id/
  );
  if (queued) {
    await assert.rejects(
      post("/api/invoke", credential.token, {
        ...loggedCall,
        requestId: requestIdOf(queued.jobId),
      }),
      /duplicate_request_id/,
      "a queued job's request ID can't be reused for a direct call"
    );
    await assert.rejects(
      post("/api/jobs", credential.token, {
        ...loggedCall,
        requestId: requestIdOf(queued.jobId),
      }),
      /duplicate_request_id/,
      "a queued job's request ID can't be queued again"
    );
  }
  const activity = await (
    await fetch(`${url}/api/operations`, {
      headers: { Authorization: `Bearer ${credential.token}` },
    })
  ).json();
  assert.equal(
    activity.operations.find((row) => row.id === requestId)?.status,
    "completed",
    "direct call is listed from the computer log"
  );
  if (cancelledQueue) {
    assert.equal(
      activity.operations.find((row) => row.jobId === cancelledQueue.jobId)
        ?.status,
      "cancelled",
      "job activity reflects the job's own status"
    );
  }
  const resolved = await post("/api/operations/resolve", credential.token, {
    deviceId: device.deviceId,
    requestId,
  });
  assert.equal(
    resolved.state,
    "finished",
    "resolution finds the computer call row"
  );
  assert.equal(
    retiredOperationTableCount(),
    initialRetiredTables,
    "direct calls and jobs do not recreate the retired D1 operations table"
  );
  console.log(
    "PASS: computer call log lists direct calls and job status, refuses duplicate request IDs across direct calls and jobs, and resolves results"
  );
  await directAnswerWaits(remote, device.deviceId, helperState);
  const path = join(directory, "sdk.txt");
  await computer.write(path, "hello");
  assert.equal((await computer.read(path)).content, "hello");
  await computer.edit(path, "hello", "goodbye");
  assert.equal(await readFile(path, "utf-8"), "goodbye");
  const editPath = join(directory, "edits.txt");
  const edit = async (edits, extra = {}) =>
    remote.invoke(device.deviceId, "files.edit", {
      path: editPath,
      edits,
      ...extra,
    });
  await computer.write(editPath, "one\r\none\r\nend\r\n");
  const token = (
    await remote.invoke(device.deviceId, "files.stat", { path: editPath })
  ).modifiedAt;
  await edit([{ oldText: "end", newText: "end" }], { expectedMtime: token });
  const edited = await edit([
    { oldText: "one", newText: "two", replaceAll: true },
    { oldText: "end", newText: "done" },
  ]);
  assert.deepEqual(edited.replacements, [2, 1]);
  assert.equal(await readFile(editPath, "utf-8"), "two\r\ntwo\r\ndone\r\n");
  await assert.rejects(edit([{ oldText: "two", newText: "x" }]), {
    message: /^edit_multiple_matches:/,
  });
  await assert.rejects(
    edit([
      { oldText: "done", newText: "x" },
      { oldText: "missing", newText: "x" },
    ]),
    (error) => {
      assert.match(error.message, /^edit_no_match:/);
      assert.match(error.message, /closest line \d+:/);
      return true;
    }
  );
  await assert.rejects(
    edit([{ oldText: "done", newText: "x" }], { expectedMtime: 0 }),
    { message: /^file_changed:/ }
  );
  assert.equal(await readFile(editPath, "utf-8"), "two\r\ntwo\r\ndone\r\n");
  const linkPath = join(directory, "edit-link.txt");
  await symlink(editPath, linkPath);
  const linkTarget = await readlink(linkPath);
  const targetBefore = await lstat(editPath);
  const hardLinkPath = join(directory, "edit-hardlink.txt");
  await link(editPath, hardLinkPath);
  const linkedEdit = await remote.invoke(device.deviceId, "files.edit", {
    path: linkPath,
    edits: [{ oldText: "done", newText: "linked" }],
  });
  assert.deepEqual(linkedEdit.replacements, [1]);
  const targetAfter = await lstat(editPath);
  assert.equal(
    targetAfter.ino,
    targetBefore.ino,
    "in-place edit preserves the target inode"
  );
  assert.equal(
    targetAfter.mode,
    targetBefore.mode,
    "in-place edit preserves the file mode"
  );
  assert.equal(
    await readFile(hardLinkPath, "utf-8"),
    "two\r\ntwo\r\nlinked\r\n",
    "hard links see the edited contents"
  );
  assert.equal(
    (await lstat(linkPath)).isSymbolicLink(),
    true,
    "editing through a symlink preserves the link"
  );
  assert.equal(await readlink(linkPath), linkTarget);
  assert.equal(
    await readFile(editPath, "utf-8"),
    "two\r\ntwo\r\nlinked\r\n",
    "editing through a symlink writes to the target"
  );
  await edit([{ oldText: "linked", newText: "done" }]);
  const hintPath = join(directory, "edit-hints.txt");
  const hintNeedle = "const importantValue = 42;";
  const hintLines = [
    ...Array.from({ length: 20_000 }, () => "const unrelatedValue = 10;"),
    `    ${hintNeedle}`,
  ];
  await computer.write(hintPath, hintLines.join("\n"));
  await assert.rejects(
    remote.invoke(device.deviceId, "files.edit", {
      path: hintPath,
      edits: [{ oldText: `\t${hintNeedle}`, newText: "changed" }],
    }),
    (error) => {
      assert.match(error.message, /^edit_no_match:/);
      assert.match(
        error.message,
        /closest line 20001:/,
        "an exact trimmed match is found beyond the distance-scoring cap"
      );
      return true;
    }
  );
  if (local && process.env.HITHER_TEST_STATE) {
    const folderId = crypto.randomUUID();
    const literal = (value) => `'${value.replaceAll("'", "''")}'`;
    localSql(
      `INSERT INTO device_folders (id, device_id, name, path) VALUES (${literal(folderId)}, ${literal(device.deviceId)}, 'edit fixture', ${literal(editPath)}); INSERT INTO connection_folders (connection_id, folder_id, mode) VALUES (${literal(credential.connectionId)}, ${literal(folderId)}, 'block')`
    );
    try {
      await assert.rejects(
        edit([{ oldText: "done", newText: "denied" }]),
        /folder_access_denied/
      );
      await assert.rejects(
        remote.invoke(device.deviceId, "files.edit", {
          path: linkPath,
          edits: [{ oldText: "done", newText: "denied" }],
        }),
        { message: /^folder_access_denied/ }
      );
      assert.equal(await readFile(editPath, "utf-8"), "two\r\ntwo\r\ndone\r\n");
    } finally {
      localSql(
        `DELETE FROM connection_folders WHERE folder_id = ${literal(folderId)}; DELETE FROM device_folders WHERE id = ${literal(folderId)}`
      );
    }
  }
  console.log(
    "PASS: ordered file edits, stable error codes, bounded hints, CRLF, stale concurrency, symlink targets and folder refusals"
  );

  assert.equal((await computer.exec("printf sdk-shell")).stdout, "sdk-shell");
  const bytes = randomBytes(400_000);
  await computer.uploadBulk(
    join(directory, "binary.bin"),
    (async function* binarySource() {
      yield bytes;
    })(),
    bytes.length
  );
  const downloaded = [];
  for await (const chunk of computer.downloadBulk(
    join(directory, "binary.bin")
  )) {
    downloaded.push(Buffer.from(chunk));
  }
  assert.deepEqual(Buffer.concat(downloaded), bytes);
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${credential.token}` } },
    })
  );
  for (const protocol of ["2025-06-18", "2025-11-25", "2026-07-28"]) {
    const compatible = new Client(
      { name: "protocol-test", version: "1" },
      {
        supportedProtocolVersions: [protocol],
        ...(protocol === "2026-07-28"
          ? { versionNegotiation: { mode: { pin: protocol } } }
          : {}),
      }
    );
    try {
      await compatible.connect(
        new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
          requestInit: {
            headers: { Authorization: `Bearer ${credential.token}` },
          },
        })
      );
      assert.ok(
        (await compatible.listTools()).tools.some(
          (tool) => tool.name === "devices"
        ),
        `${protocol} lists tools`
      );
      const response = await compatible.callTool({
        name: "devices",
        arguments: { action: "list" },
      });
      assert.equal(response.isError, undefined, `${protocol} calls tools`);
      const executed = await compatible.callTool({
        name: "terminal",
        arguments: {
          action: "exec",
          deviceId: device.deviceId,
          command: "printf protocol-test",
        },
      });
      assert.equal(
        JSON.parse(executed.content[0].text).result.stdout,
        "protocol-test",
        `${protocol} reaches the helper`
      );
    } finally {
      await compatible.close();
    }
  }
  console.log(
    "PASS: MCP 2025-06-18, 2025-11-25 and 2026-07-28 list tools and execute helper commands"
  );
  const info = mcp.getServerVersion();
  assert.equal(
    info.websiteUrl,
    `${url}/`,
    "MCP clients receive the public website"
  );
  assert.equal(
    info.title,
    "Hither",
    "MCP clients receive the product display name"
  );
  const [icon] = info.icons ?? [];
  assert.ok(icon, "MCP initialize advertises a product icon");
  assert.equal(
    new URL(icon.src).origin,
    url,
    "The MCP icon uses this deployment"
  );
  const iconResponse = await fetch(icon.src);
  assert.equal(
    iconResponse.status,
    200,
    "The advertised MCP icon is accessible"
  );
  assert.match(iconResponse.headers.get("content-type"), /image\/png/);
  console.log(
    "PASS: MCP initialize supplies a display name, website and accessible product icon"
  );
  const tools = await mcp.listTools();
  assert.ok(tools.tools.some((tool) => tool.name === "terminal"));
  assert.ok(
    Buffer.byteLength(JSON.stringify(tools)) <= 16_500,
    `tools/list stays within 16,500 bytes (got ${Buffer.byteLength(JSON.stringify(tools))})`
  );
  const defaults = {
    files_read: "read",
    terminal: "exec",
    browser: "call",
    desktop: "call",
    devices: "list",
  };
  for (const tool of tools.tools) {
    assert.equal(
      tool.inputSchema.properties.action.default,
      defaults[tool.name],
      `An agent sees the action default for ${tool.name}`
    );
    assert.equal(
      tool.annotations.readOnlyHint,
      tool.name === "files_read",
      `An agent sees whether ${tool.name} can change state`
    );
    assert.equal(
      tool.annotations.destructiveHint,
      !["files_read", "devices", "help"].includes(tool.name),
      `An agent sees whether ${tool.name} can be destructive`
    );
  }
  const queueSchema = tools.tools.find(
    (tool) => tool.name === "jobs"
  ).inputSchema;
  assert.deepEqual(
    queueSchema.properties.tool.enum,
    tools.tools
      .filter(
        (tool) => !["devices", "jobs", "help", "transfer"].includes(tool.name)
      )
      .map((tool) => tool.name),
    "An agent sees queueable tool names as an enum, without transfer"
  );
  assert.equal(
    queueSchema.properties.args.type,
    "object",
    "Queued action args remain a record"
  );
  for (const [name, args, fields] of [
    ["files_read", {}, ["path"]],
    ["files_write", { action: "edit" }, ["path", "edits"]],
    ["terminal", {}, ["command"]],
    ["browser", { action: "navigate" }, ["url", "direction"]],
    ["browser", { action: "click" }, ["ref"]],
    ["desktop", { action: "type", ref: "@s:e1" }, ["text"]],
  ]) {
    const response = await mcp.callTool({ name, arguments: args });
    assert.equal(
      response.isError,
      true,
      "Invalid arguments fail before execution"
    );
    const error = JSON.parse(response.content[0].text);
    assert.ok(error.next.includes(name), "Validation hints name the tool");
    for (const field of fields) {
      assert.ok(
        error.next.includes(field),
        `Validation hints name field ${field}`
      );
    }
    assert.doesNotMatch(
      error.next,
      /history/,
      "Unexecuted calls ask for corrected arguments"
    );
  }
  console.log(
    "PASS: agents see action defaults, destructive annotations, queueable tool enum and field-specific validation hints over MCP"
  );
  for (const { name, args, field } of [
    {
      name: "browser",
      args: { action: "snapshot", filePath: "/x" },
      field: "filePath",
    },
    {
      name: "browser",
      args: { action: "screenshot", filePath: "/x" },
      field: "filePath",
    },
    {
      name: "desktop",
      args: { action: "press", combo: "cmd+q", force: true },
      field: "force",
    },
    {
      name: "desktop",
      args: { action: "screenshot", output_path: "/x" },
      field: "output_path",
    },
    {
      name: "desktop",
      args: { action: "launch", app: "Terminal", env: ["A=1"] },
      field: "env",
    },
  ]) {
    const refused = await mcp.callTool({ name, arguments: args });
    assert.equal(
      refused.isError,
      true,
      `${name} ${args.action} refuses ${field}`
    );
    assert.match(
      refused.content[0].text,
      new RegExp(field),
      `The refusal names ${field}`
    );
  }
  const profilesShortcut = await mcp.callTool({
    name: "browser",
    arguments: { action: "profiles" },
  });
  assert.deepEqual(
    JSON.parse(profilesShortcut.content[0].text).result,
    { profiles: [] },
    "The browser profiles shortcut reaches the helper as profiles/list"
  );
  const queuedShortcut = await mcp.callTool({
    name: "jobs",
    arguments: {
      action: "queue",
      tool: "browser",
      args: { action: "profiles" },
    },
  });
  const queuedShortcutJob = JSON.parse(queuedShortcut.content[0].text);
  const shortcutResult = await mcp.callTool({
    name: "jobs",
    arguments: { action: "wait", jobId: queuedShortcutJob.jobId },
  });
  assert.equal(shortcutResult.isError, false, "A queued shortcut completes");
  assert.deepEqual(
    JSON.parse(shortcutResult.content[0].text).reply.result,
    { profiles: [] },
    "jobs queue translates a browser shortcut before it reaches the helper"
  );
  console.log(
    "PASS: browser and desktop shortcuts refuse unsafe fields and translate into calls, directly and through jobs queue"
  );
  const listed = await mcp.callTool({
    name: "devices",
    arguments: { action: "list" },
  });
  assert.ok(
    JSON.parse(listed.content[0].text).devices.some(
      (item) => item.id === device.deviceId && item.online
    )
  );
  const connectionCard = await mcp.callTool({
    name: "devices",
    arguments: { action: "status", connectionId: credential.connectionId },
  });
  const statusResponse = await fetch(
    `${url}/api/connections/${credential.connectionId}`,
    { headers: { Authorization: `Bearer ${credential.token}` } }
  );
  assert.equal(
    statusResponse.status,
    200,
    "The connection status REST endpoint remains available"
  );
  const connectionStatus = await statusResponse.json();
  assert.deepEqual(
    JSON.parse(connectionCard.content[0].text),
    connectionStatus,
    "Connection card metadata preserves the original status text"
  );
  assert.ok(
    connectionCard._meta.hither.permissions.read,
    "The active card receives approved Files permission"
  );
  assert.equal(
    connectionCard._meta.hither.permissions.terminal,
    "sandboxed",
    "The active card receives the locally approved Terminal mode"
  );
  console.log(
    "PASS: active connection card permissions reflect local approval without changing text results"
  );
  const result = await mcp.callTool({
    name: "terminal",
    arguments: {
      action: "exec",
      deviceId: device.deviceId,
      command: "printf mcp-shell",
    },
  });
  assert.equal(JSON.parse(result.content[0].text).result.stdout, "mcp-shell");
  const streams = await mcp.callTool({
    name: "terminal",
    arguments: {
      action: "exec",
      command: "printf out; printf err >&2; read answer",
      yieldMs: 1000,
    },
  });
  const liveStreams = JSON.parse(streams.content[0].text).result;
  assert.equal(liveStreams.stdout, "out", "live exec keeps stdout separate");
  assert.equal(liveStreams.stderr, "err", "live exec keeps stderr separate");
  const finishedStreams = await mcp.callTool({
    name: "terminal",
    arguments: {
      action: "write",
      sessionId: liveStreams.sessionId,
      input: "done\n",
      cursor: 0,
    },
  });
  const finished = JSON.parse(finishedStreams.content[0].text).result;
  assert.equal(finished.stdout, "out", "finished write preserves stdout");
  assert.equal(finished.stderr, "err", "finished write preserves stderr");
  const storedStreams = await post("/api/invoke", credential.token, {
    operation: "shell.read",
    args: { sessionId: liveStreams.sessionId, cursor: 0 },
    requestId: crypto.randomUUID(),
  });
  assert.equal(
    storedStreams.result.stdout,
    "out",
    "REST finished status preserves stdout"
  );
  assert.equal(
    storedStreams.result.stderr,
    "err",
    "REST finished status preserves stderr"
  );
  const mcpRead = JSON.parse(
    (
      await mcp.callTool({
        name: "terminal",
        arguments: {
          action: "read",
          sessionId: liveStreams.sessionId,
          cursor: 0,
        },
      })
    ).content[0].text
  ).result;
  assert.deepEqual(
    [mcpRead.stdout, mcpRead.stderr, mcpRead.data, mcpRead.status],
    ["out", "err", undefined, "completed"],
    "MCP read returns each stream once"
  );
  console.log(
    "PASS: live and finished terminal reads preserve separate stdout and stderr"
  );
  const late = JSON.parse(
    (
      await mcp.callTool({
        name: "terminal",
        arguments: {
          action: "exec",
          command: "sleep 1; printf late",
          yieldMs: 0,
        },
      })
    ).content[0].text
  ).result;
  const readStarted = performance.now();
  const lateRead = JSON.parse(
    (
      await mcp.callTool({
        name: "terminal",
        arguments: { action: "read", sessionId: late.sessionId },
      })
    ).content[0].text
  ).result;
  assert.equal(lateRead.stdout, "late", "read waits for output by default");
  assert.ok(
    performance.now() - readStarted < 10_000,
    "read returns once output arrives, not at the end of its wait"
  );
  const emptyWrite = await mcp.callTool({
    name: "terminal",
    arguments: { action: "write", sessionId: late.sessionId, input: "" },
  });
  assert.equal(emptyWrite.isError, true, "write needs input; read waits");
  const wide = JSON.parse(
    (
      await mcp.callTool({
        name: "terminal",
        arguments: { action: "exec", command: "printf '%600000s' end" },
      })
    ).content[0].text
  );
  assert.equal(wide.result.more, true, "a long exec result reports more");
  assert.match(wide.next, /"action":"read"/, "more says how to drain it");
  let wideOutput = wide.result.stdout;
  let widePage = wide.result;
  while (widePage.more) {
    widePage = JSON.parse(
      (
        await mcp.callTool({
          name: "terminal",
          arguments: {
            action: "read",
            sessionId: widePage.sessionId,
            cursor: widePage.cursor,
          },
        })
      ).content[0].text
    ).result;
    wideOutput += widePage.stdout;
  }
  assert.equal(wideOutput.length, 600_000);
  assert.ok(wideOutput.endsWith("end"));
  console.log(
    "PASS: MCP read waits for output, write needs input, and long output drains with read"
  );
  const listener = createServer((socket) => socket.end());
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const port = listener.address().port;
    for (const [host, targetPort, blocked] of [
      ["127.0.0.1", port, true],
      ["203.0.113.1", 1, false],
    ]) {
      const response = await mcp.callTool({
        name: "terminal",
        arguments: {
          action: "exec",
          command: `curl --noproxy '*' --connect-timeout 2 http://${host}:${targetPort}/`,
          yieldMs: 5000,
        },
      });
      const output = JSON.parse(response.content[0].text).result;
      assert.equal(
        output.sandbox.blocked,
        blocked,
        `Sandbox reports local network refusals without blaming public destinations: ${host}`
      );
      if (blocked) {
        assert.match(
          output.stderr,
          /<sandbox_violations>/,
          "A direct loopback failure includes a sandbox violation"
        );
        assert.ok(
          output.stderr.includes(`127.0.0.1 port ${port}`),
          "The violation names the refused loopback address and port"
        );
      }
    }
  } finally {
    await new Promise((resolve, reject) =>
      listener.close((error) => (error ? reject(error) : resolve()))
    );
  }
  console.log(
    "PASS: real sandbox reports refused loopback listener address and port, without flagging a failing public destination"
  );
  for (const command of ["python3 -i", "node -i"]) {
    const repl = await mcp.callTool({
      name: "terminal",
      arguments: { action: "exec", command, yieldMs: 5000 },
    });
    const started = JSON.parse(repl.content[0].text).result;
    assert.equal(
      started.waitingForInput,
      true,
      `${command} exec detects its prompt`
    );
    try {
      const before = performance.now();
      const answer = await mcp.callTool({
        name: "terminal",
        arguments: {
          action: "write",
          sessionId: started.sessionId,
          input: "1+1\n",
          yieldMs: 5000,
        },
      });
      const elapsed = performance.now() - before;
      const reply = JSON.parse(answer.content[0].text).result;
      assert.match(
        reply.stdout,
        /2/,
        "the write response contains the REPL answer"
      );
      assert.equal(
        reply.waitingForInput,
        true,
        `${command} write detects its next prompt`
      );
      assert.ok(
        elapsed < 1000,
        `${command} returns well before the 5000 ms yield window: ${elapsed} ms`
      );
      assert.equal(
        (
          await remote.invoke(device.deviceId, "shell.status", {
            sessionId: started.sessionId,
          })
        ).waitingForInput,
        true
      );
      console.log(JSON.stringify({ command, promptResponseMs: elapsed }));
    } finally {
      const killed = await mcp.callTool({
        name: "terminal",
        arguments: { action: "kill", sessionId: started.sessionId },
      });
      assert.equal(
        JSON.parse(killed.content[0].text).result.waitingForInput,
        false
      );
    }
  }
  const plain = await mcp.callTool({
    name: "terminal",
    arguments: {
      action: "exec",
      command: "printf 'value > '; cat",
      yieldMs: 200,
    },
  });
  const plainSession = JSON.parse(plain.content[0].text).result;
  try {
    assert.equal(
      plainSession.waitingForInput,
      false,
      "a greater-than sign mid-line is plain output"
    );
    const plainWrite = await mcp.callTool({
      name: "terminal",
      arguments: {
        action: "write",
        sessionId: plainSession.sessionId,
        input: "value > \n",
      },
    });
    const plainReply = JSON.parse(plainWrite.content[0].text).result;
    assert.match(plainReply.stdout, /value > /);
    assert.equal(
      plainReply.waitingForInput,
      false,
      "plain echoed output uses the quiet fallback"
    );
  } finally {
    await mcp.callTool({
      name: "terminal",
      arguments: { action: "kill", sessionId: plainSession.sessionId },
    });
  }
  console.log(
    "PASS: Python and Node exec/write/status detect prompts promptly, exit clears waiting, and mid-line output uses the quiet fallback"
  );
  const sleeper = await mcp.callTool({
    name: "terminal",
    arguments: { action: "exec", command: "sleep 120", yieldMs: 0 },
  });
  const sessionId = JSON.parse(sleeper.content[0].text).result.sessionId;
  const killed = await mcp.callTool({
    name: "terminal",
    arguments: { action: "kill", sessionId },
  });
  const final = JSON.parse(killed.content[0].text).result;
  assert.equal(
    final.status,
    "killed",
    "kill response itself proves session exit"
  );
  assert.equal(typeof final.signal, "string", "kill reports the signal");
  assert.equal(typeof final.cursor, "number");
  console.log(
    "PASS: terminal kill waits for a sleeping session to exit and returns its final cursor"
  );
  const namedRequest = crypto.randomUUID();
  const named = JSON.parse(
    (
      await mcp.callTool({
        name: "terminal",
        arguments: {
          action: "exec",
          command: "printf named",
          requestId: namedRequest,
        },
      })
    ).content[0].text
  ).result;
  assert.equal(
    named.sessionId,
    `${device.deviceId}.${namedRequest}`,
    "exec names its session with the call ID <deviceId>.<requestId>"
  );
  assert.deepEqual(
    [named.status, named.exitCode, named.signal],
    ["completed", 0, null],
    "a finished exec reports completed"
  );
  console.log("PASS: terminal exec returns sessionId equal to its call ID");
  await sessionsAcrossComputers(mcp, post, credential.token, device.deviceId);
  const contents = await mcp.callTool({
    name: "files_read",
    arguments: { action: "read", path },
  });
  assert.equal(JSON.parse(contents.content[0].text).result.content, "goodbye");
  for (const [name, bytes] of [
    [
      "binary.zip",
      Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(128)]),
    ],
    ["random.bin", randomBytes(2048)],
  ]) {
    const source = join(directory, name);
    await writeFile(source, bytes);
    const reply = await mcp.callTool({
      name: "files_read",
      arguments: { action: "read", path: source },
    });
    const result = JSON.parse(reply.content[0].text).result;
    assert.equal(result.binary, true, "binary content is identified");
    assert.equal(result.content, undefined, "binary bytes never become text");
    assert.equal(result.status, "partial", "missing content is incomplete");
    const raw = await mcp.callTool({
      name: "files_read",
      arguments: { action: "read", path: source, encoding: "base64" },
    });
    const encoded = JSON.parse(raw.content[0].text).result.base64;
    const target = join(directory, `${String(name)}.copy`);
    const written = await mcp.callTool({
      name: "files_write",
      arguments: {
        action: "write",
        path: target,
        content: encoded,
        encoding: "base64",
      },
    });
    assert.equal(written.isError, undefined);
    assert.equal(
      createHash("sha256")
        .update(await readFile(target))
        .digest("hex"),
      createHash("sha256").update(bytes).digest("hex"),
      "base64 round trip preserves bytes"
    );
  }
  const unicodePath = join(directory, "unicode.txt");
  const unicodeText = "Hello 😀 中文 日本語";
  await writeFile(unicodePath, unicodeText);
  const unicodeRead = await mcp.callTool({
    name: "files_read",
    arguments: { action: "read", path: unicodePath },
  });
  assert.equal(
    JSON.parse(unicodeRead.content[0].text).result.content,
    unicodeText
  );
  console.log(
    "PASS: binary reads refuse text, base64 round trips preserve SHA256, and Unicode stays text"
  );
  const workbookPath = join(directory, "workbook.xlsx");
  await writeFile(
    workbookPath,
    officeZip({
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>',
      "_rels/.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      "xl/workbook.xml":
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Hello 中文</t></si></sst>',
      "xl/worksheets/sheet1.xml":
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42.50</v></c></row><row r="2"><c r="A2"><v>45123</v></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet2.xml":
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Other</t></is></c></row></sheetData></worksheet>',
    })
  );
  const officeRead = async (path, extra = {}) => {
    const reply = await mcp.callTool({
      name: "files_read",
      arguments: { action: "read", path, ...extra },
    });
    assert.equal(reply.isError, undefined);
    return JSON.parse(reply.content[0].text).result;
  };
  const workbook = await officeRead(workbookPath);
  assert.equal(
    workbook.content,
    "First\nHello 中文\t42.50\n45123\nSecond\nOther"
  );
  assert.equal(workbook.format, "xlsx");
  assert.equal(workbook.binary, undefined);
  assert.equal(workbook.status, "complete");
  const selected = await officeRead(workbookPath, { sheet: "First", limit: 1 });
  assert.equal(selected.status, "partial");
  assert.equal(
    (
      await officeRead(workbookPath, {
        sheet: "First",
        cursor: selected.cursor,
      })
    ).content,
    "45123"
  );
  const docxPath = join(directory, "table.docx");
  await writeFile(
    docxPath,
    officeZip({
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      "_rels/.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      "word/document.xml":
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Paragraph</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>7</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
    })
  );
  assert.equal(
    (await officeRead(docxPath)).content,
    "Paragraph\n| Name | Value |\n| --- | --- |\n| A | 7 |"
  );
  const refusedOfficeWrite = await mcp.callTool({
    name: "files_write",
    arguments: { action: "write", path: docxPath, content: "replacement" },
  });
  assert.equal(
    refusedOfficeWrite.isError,
    true,
    "Office text writes are refused"
  );
  const refusedOfficeEdit = await mcp.callTool({
    name: "files_write",
    arguments: {
      action: "edit",
      path: docxPath,
      edits: [{ oldText: "Paragraph", newText: "replacement" }],
    },
  });
  assert.equal(
    refusedOfficeEdit.isError,
    true,
    "Office text edits are refused"
  );
  assert.match(
    JSON.stringify(refusedOfficeEdit),
    /office_write_requires_base64/,
    "Office edit refusal tells the agent to use base64"
  );
  const officeCopy = join(directory, "copy.docx");
  const officeBytes = await readFile(docxPath);
  const officeWrite = await mcp.callTool({
    name: "files_write",
    arguments: {
      action: "write",
      path: officeCopy,
      content: officeBytes.toString("base64"),
      encoding: "base64",
    },
  });
  assert.equal(
    officeWrite.isError,
    undefined,
    "Office base64 writes remain available"
  );
  assert.deepEqual(await readFile(officeCopy), officeBytes);
  const pptxPath = join(directory, "slides.pptx");
  await writeFile(
    pptxPath,
    officeZip({
      "ppt/presentation.xml":
        '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
      "ppt/slides/slide1.xml":
        "<p:sld><a:p><a:r><a:t>Slide text</a:t></a:r></a:p></p:sld>",
    })
  );
  assert.equal((await officeRead(pptxPath)).content, "Slide 1\nSlide text");
  for (const officePath of [workbookPath, docxPath, pptxPath]) {
    const original = await readFile(officePath);
    const rawOffice = await officeRead(officePath, { encoding: "base64" });
    assert.equal(rawOffice.status, "complete");
    assert.equal(
      rawOffice.content,
      undefined,
      "base64 bypasses Office text extraction"
    );
    assert.equal(rawOffice.format, undefined);
    assert.deepEqual(
      Buffer.from(rawOffice.base64, "base64"),
      original,
      "Office base64 reads preserve exact bytes"
    );
    assert.equal(
      rawOffice.mimeType,
      (await officeRead(officePath)).mimeType,
      "raw and extracted Office reads share the MIME type"
    );
  }
  console.log(
    "PASS: Office reads extract sheets, shared strings, stored numbers, row pages, paragraphs, tables, slides and exact base64 bytes"
  );
  const home = await mcp.callTool({
    name: "files_read",
    arguments: { action: "stat", path: "~" },
  });
  const relativeHome = await mcp.callTool({
    name: "files_read",
    arguments: { action: "stat", path: "." },
  });
  assert.equal(home.isError, undefined, "bare tilde resolves to home");
  assert.equal(
    relativeHome.isError,
    undefined,
    "relative paths resolve to home"
  );
  const globRoot = join(directory, "glob-tree");
  await mkdir(join(globRoot, "src"), { recursive: true });
  await writeFile(join(globRoot, "top.py"), "");
  await writeFile(join(globRoot, "src", "nested.py"), "");
  await writeFile(join(globRoot, "src", "skip.ts"), "");
  const globbed = await mcp.callTool({
    name: "files_read",
    arguments: { action: "list", path: globRoot, glob: "**/*.py" },
  });
  assert.deepEqual(
    JSON.parse(globbed.content[0].text)
      .result.entries.map((entry) => entry.path)
      .toSorted((a, b) => a.localeCompare(b)),
    [join(globRoot, "src", "nested.py"), join(globRoot, "top.py")],
    "MCP list glob matches paths relative to the listed folder"
  );
  const folderPages = [];
  let folderCursor;
  do {
    const reply = await mcp.callTool({
      name: "files_read",
      arguments: {
        action: "read",
        path: globRoot,
        limit: 1,
        ...(folderCursor ? { cursor: folderCursor } : {}),
      },
    });
    assert.equal(reply.isError, undefined, "a folder read is not an error");
    const page = JSON.parse(reply.content[0].text).result;
    folderPages.push(page);
    folderCursor = page.cursor;
  } while (folderCursor);
  assert.deepEqual(
    folderPages.map((page) => [page.status, page.entries.length]),
    [
      ["partial", 1],
      ["complete", 1],
    ],
    "MCP read pages through a folder with limit and cursor"
  );
  assert.deepEqual(
    folderPages
      .flatMap((page) => page.entries)
      .map((entry) => [entry.path, entry.directory])
      .toSorted(([a], [b]) => a.localeCompare(b)),
    [
      [join(globRoot, "src"), true],
      [join(globRoot, "top.py"), false],
    ]
  );
  const restFolder = await remote.invoke(device.deviceId, "files.read", {
    path: join(globRoot, "src"),
  });
  assert.deepEqual(
    [
      restFolder.status,
      restFolder.entries
        .map((entry) => entry.path)
        .toSorted((a, b) => a.localeCompare(b)),
    ],
    [
      "complete",
      [join(globRoot, "src", "nested.py"), join(globRoot, "src", "skip.ts")],
    ],
    "the helper lists a folder within the one files.read call"
  );
  console.log(
    "PASS: reading a folder lists it in one helper call, paged by limit and cursor"
  );
  for (const [name, bytes, mimeType, kind] of [
    ["image.dat", Buffer.from("89504e470d0a1a0a", "hex"), "image/png", "image"],
    [
      "document.dat",
      textPdf("Hither PDF text reaches the agent"),
      "application/pdf",
      "resource",
    ],
  ]) {
    const mediaPath = join(directory, name);
    await writeFile(mediaPath, bytes);
    const mediaRequestId = crypto.randomUUID();
    const media = await mcp.callTool({
      name: "files_read",
      arguments: { action: "read", path: mediaPath, requestId: mediaRequestId },
    });
    const mediaReply = JSON.parse(media.content[0].text);
    assert.deepEqual(
      Object.keys(mediaReply).toSorted(),
      Object.keys(JSON.parse(contents.content[0].text)).toSorted(),
      "media and text reads retain the same reply envelope"
    );
    assert.equal(
      mediaReply.requestId,
      mediaRequestId,
      "media reply retains request ID"
    );
    assert.equal(mediaReply.id, mediaRequestId, "media reply retains call ID");
    assert.equal(
      mediaReply.deviceId,
      device.deviceId,
      "media reply retains computer ID"
    );
    const metadata = mediaReply.result;
    assert.equal(
      metadata.status,
      "complete",
      "media text reports completeness"
    );
    assert.deepEqual(
      metadata.skipped,
      [],
      "media text reports skipped entries"
    );
    assert.equal(
      metadata.scannedBytes,
      bytes.length,
      "media text reports scanned bytes"
    );
    assert.equal(metadata.size, bytes.length);
    assert.equal(metadata.name, name);
    assert.equal(metadata.mimeType, mimeType);
    assert.equal(
      metadata.base64,
      undefined,
      "binary payload stays in the media block"
    );
    if (kind === "resource") {
      assert.equal(
        metadata.totalPages,
        1,
        "PDF metadata includes extracted page count"
      );
      assert.equal(
        metadata.text,
        undefined,
        "PDF text is sent once, in its own block"
      );
    }
    assert.equal(
      media.content.at(-1).type,
      kind,
      "magic bytes select native MCP media content"
    );
    const data =
      kind === "image" ? media.content[1] : media.content.at(-1).resource;
    if (kind === "resource") {
      assert.match(
        media.content[1].text,
        /Hither PDF text reaches the agent/,
        "PDF text reaches text-only MCP clients"
      );
      assert.match(
        media.content[1].text,
        /1 page/,
        "PDF extraction reports page count"
      );
    }
    assert.equal(data.mimeType, mimeType);
    assert.equal(data.data ?? data.blob, bytes.toString("base64"));
    const rest = await post("/api/invoke", credential.token, {
      operation: "files.read",
      args: { path: mediaPath },
      requestId: crypto.randomUUID(),
    });
    const { base64: _base64, text: _text, ...restMetadata } = rest.result;
    assert.deepEqual(
      metadata,
      restMetadata,
      "media text retains every result field except base64 and PDF text"
    );
    if (kind === "resource") {
      assert.match(
        rest.result.text,
        /Hither PDF text reaches the agent/,
        "REST includes extracted PDF text"
      );
      assert.equal(rest.result.totalPages, 1);
    }
    assert.equal(
      rest.result.base64,
      bytes.toString("base64"),
      "REST returns base64 media"
    );
  }
  console.log(
    "PASS: omitted computer ID, home paths and native MCP media reads"
  );
  for (const [name, text, expected] of [
    ["blank.pdf", "", /No extractable text.*1 page/],
    ["long.pdf", "x".repeat(100_100), /Text truncated at 100000 characters/],
  ]) {
    const pdfPath = join(directory, name);
    await writeFile(pdfPath, textPdf(text));
    const result = await mcp.callTool({
      name: "files_read",
      arguments: { action: "read", path: pdfPath },
    });
    assert.match(
      result.content[1].text,
      expected,
      "PDF extraction explains missing or truncated text"
    );
    assert.ok(
      result.content[1].text.length < 100_200,
      "PDF text output stays bounded"
    );
    assert.equal(
      result.content[2].type,
      "resource",
      "PDF resource remains available"
    );
  }
  console.log(
    "PASS: PDF text, page count, truncation and no-text fallback reach MCP and REST"
  );
  const homeRelativeRead = await mcp.callTool({
    name: "files_read",
    arguments: { action: "read", path: relative(homedir(), path) },
  });
  assert.equal(
    JSON.parse(homeRelativeRead.content[0].text).result.content,
    "goodbye",
    "relative file paths start at home rather than helper cwd"
  );
  const shellHome = await mcp.callTool({
    name: "terminal",
    arguments: { action: "exec", command: "pwd", cwd: "." },
  });
  assert.equal(
    JSON.parse(shellHome.content[0].text).result.stdout.trim(),
    homedir(),
    "shell cwd uses home-relative paths"
  );
  const implicitJob = await post("/api/jobs", credential.token, {
    operation: "files.stat",
    args: { path },
    requestId: crypto.randomUUID(),
  });
  const implicitFinished = await post("/api/jobs/wait", credential.token, {
    jobId: implicitJob.jobId,
  });
  assert.equal(
    implicitFinished.status,
    "completed",
    "queue uses the sole computer when deviceId is omitted"
  );
  const largePdf = join(directory, "large.pdf");
  const pdfBytes = Buffer.alloc(3_900_000, 32);
  pdfBytes.write("%PDF-1.7\n");
  await writeFile(largePdf, pdfBytes);
  const pdf = await mcp.callTool({
    name: "files_read",
    arguments: { action: "read", path: largePdf },
  });
  assert.equal(
    pdf.content.at(-1).resource.blob.length,
    pdfBytes.toString("base64").length,
    "PDFs above the text limit remain whole"
  );
  assert.match(
    pdf.content[1].text,
    /extraction failed/i,
    "invalid PDFs retain the resource with an extraction failure explanation"
  );
  await writeFile(largePdf, Buffer.concat([pdfBytes, Buffer.alloc(200_000)]));
  const tooLarge = await mcp.callTool({
    name: "files_read",
    arguments: { action: "read", path: largePdf },
  });
  assert.equal(tooLarge.isError, true);
  assert.match(
    tooLarge.content[0].text,
    /transfer action download/,
    "oversized media points to transfer download"
  );
  const smallExport = await mcp.callTool({
    name: "transfer",
    arguments: { action: "download", path },
  });
  const smallReady = JSON.parse(smallExport.content[0].text).result;
  assert.equal(
    smallReady.status,
    "ready",
    "small exports return a download link without a model poll"
  );
  assert.ok(smallReady.downloadUrl);
  const unattached = await oauthAgent(url, "", "No computer");
  await assert.rejects(
    async () =>
      post("/api/invoke", unattached.token, {
        operation: "files.stat",
        args: { path: "~" },
        requestId: crypto.randomUUID(),
      }),
    /no_computer/
  );
  const choices = [];
  for (const name of ["First choice", "Second choice", "Third choice"]) {
    const pending = await post("/api/connect/request", unattached.token, {});
    const key = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await post("/api/connect/view", key, {});
    const added = await post("/api/devices/register", null, {
      code: view.code,
      name,
      deviceToken: randomBytes(32).toString("hex"),
    });
    choices.push({ id: added.deviceId, name, online: false });
  }
  for (const endpoint of ["/api/invoke", "/api/jobs"]) {
    const response = await fetch(`${url}${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${unattached.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operation: "files.stat",
        args: { path: "~" },
        requestId: crypto.randomUUID(),
      }),
    });
    const required = await response.json();
    assert.equal(
      required.error,
      "device_required",
      "multiple usable computers require a choice"
    );
    assert.deepEqual(
      required.computers.toSorted((a, b) => a.name.localeCompare(b.name)),
      choices
    );
  }
  console.log(
    "PASS: computer selection returns actionable zero and multiple computer errors"
  );
  const bulkBytes = randomBytes(40 * 1024 ** 2 + 123);
  const bulkSource = join(directory, "dump.zip");
  const spillPdf = join(directory, "spill.pdf");
  const spillPdfContents = Buffer.concat([
    textPdf("Large PDF text"),
    Buffer.alloc(2_200_000, 32),
  ]);
  await writeFile(spillPdf, spillPdfContents);
  const spillPdfBytes = spillPdfContents.length;
  await writeFile(bulkSource, bulkBytes);
  const exportStarted = performance.now();
  const exported = await mcp.callTool({
    name: "transfer",
    arguments: {
      action: "download",
      deviceId: device.deviceId,
      path: bulkSource,
      destination: "/workspace/dump.zip",
    },
  });
  assert.ok(!exported.isError, JSON.stringify(exported));
  const job = JSON.parse(exported.content[0].text).result;
  const exportAcceptedMs = performance.now() - exportStarted;
  const ready =
    job.status === "ready"
      ? job
      : await computer.waitBulk(job.transferId, { timeoutMs: 120_000 });
  const exportReadyMs = performance.now() - exportStarted;
  assert.equal(ready.size, bulkBytes.length);
  assert.equal(ready.uploadedBytes, bulkBytes.length);
  assert.equal(new URL(ready.downloadUrl).origin, url);
  const downloadStarted = performance.now();
  const download = await fetch(ready.downloadUrl);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("Content-Type"), "application/zip");
  assert.match(
    download.headers.get("Content-Disposition"),
    /filename\*=UTF-8''dump.zip/
  );
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bulkBytes);
  const exportDownloadMs = performance.now() - downloadStarted;
  const range = await fetch(ready.downloadUrl, {
    headers: { Range: "bytes=8-99" },
  });
  assert.equal(range.status, 206);
  assert.deepEqual(
    Buffer.from(await range.arrayBuffer()),
    bulkBytes.subarray(8, 100)
  );
  const suffix = await fetch(ready.downloadUrl, {
    headers: { Range: "bytes=-20" },
  });
  assert.equal(suffix.status, 206);
  assert.deepEqual(
    Buffer.from(await suffix.arrayBuffer()),
    bulkBytes.subarray(-20)
  );
  const invalidRange = await fetch(ready.downloadUrl, {
    headers: { Range: `bytes=${bulkBytes.length}-` },
  });
  assert.equal(invalidRange.status, 416);
  assert.equal(
    (await fetch(ready.downloadUrl.replace(/key=[^&]+/, "key=wrong"))).status,
    401
  );
  const anotherCredential = await approve(true);
  const another = await new Hither({
    url,
    token: anotherCredential.token,
  }).device(device.deviceId);
  await assert.rejects(
    async () => another.bulkStatus(job.transferId),
    (error) => error.code === "transfer_not_found"
  );
  const readOnly = await approve(true, {
    read: "all",
    write: "off",
    terminal: "off",
    browser: false,
    mcp: false,
    desktop: false,
  });
  const reader = await new Hither({ url, token: readOnly.token }).device(
    device.deviceId
  );
  await assert.rejects(
    async () =>
      reader.write(join(directory, "read-only-denied.txt"), "blocked"),
    (error) => error.code === "device_operation_not_allowed"
  );
  await assert.rejects(
    reader.edit(path, "done", "denied"),
    (error) => error.code === "device_operation_not_allowed"
  );
  const streamedHash = createHash("sha256");
  for await (const chunk of computer.downloadBulk(bulkSource, {
    signal: AbortSignal.timeout(60_000),
  })) {
    streamedHash.update(chunk);
  }
  assert.equal(
    streamedHash.digest("hex"),
    createHash("sha256").update(bulkBytes).digest("hex")
  );
  const uploadedPath = join(directory, "received.zip");
  async function* source() {
    for (let offset = 0; offset < bulkBytes.length; offset += 123_456) {
      yield bulkBytes.subarray(offset, offset + 123_456);
    }
  }
  const importStarted = performance.now();
  const uploaded = await computer.uploadBulk(
    uploadedPath,
    source(),
    bulkBytes.length,
    { signal: AbortSignal.timeout(60_000) }
  );
  const importCompletedMs = performance.now() - importStarted;
  assert.equal(uploaded.status, "completed");
  assert.deepEqual(await readFile(uploadedPath), bulkBytes);
  await computer.uploadBulk(
    join(directory, "empty.bin"),
    (async function* noChunks() {})(),
    0
  );
  assert.equal((await readFile(join(directory, "empty.bin"))).length, 0);
  const brokenPath = join(directory, "checked-upload.bin");
  const broken = await computer.prepareBulkUpload(10, brokenPath);
  assert.equal(broken.pathChecked, true, "an online helper checks the path");
  await assert.rejects(
    computer.prepareBulkUpload(10, directory),
    (error) => error.code === "destination_is_directory"
  );
  const uploadPart = async (bytes) =>
    fetch(`${broken.uploadUrl}&partNumber=1`, { method: "PUT", body: bytes });
  const badPart = await uploadPart(new Uint8Array(11));
  assert.equal(badPart.status, 400);
  assert.equal((await badPart.json()).error, "invalid_part_size");
  assert.equal(
    (await fetch(broken.completeUrl, { method: "POST" })).status,
    409
  );
  const partBytes = new Uint8Array(10);
  assert.equal((await uploadPart(new Uint8Array(10).fill(1))).status, 200);
  assert.equal(
    (await uploadPart(partBytes)).status,
    200,
    "a repeated part replaces the earlier one"
  );
  const progress = await computer.bulkStatus(broken.transferId);
  assert.equal(progress.status, "uploading");
  assert.equal(progress.uploadedBytes, partBytes.length);
  assert.equal(
    (await fetch(broken.completeUrl, { method: "POST" })).status,
    200
  );
  assert.equal(
    (await uploadPart(partBytes)).status,
    401,
    "the upload link stops working once the upload is queued"
  );
  assert.equal(
    (await computer.waitBulk(broken.transferId, { timeoutMs: 60_000 })).status,
    "completed"
  );
  assert.deepEqual(await readFile(brokenPath), Buffer.from(partBytes));
  await computer.cancelBulk(job.transferId);
  assert.equal((await fetch(ready.downloadUrl)).status, 401);
  const spilled = await remote.queue(device.deviceId, "files.read", {
    path: spillPdf,
  });
  const spilledResult = await remote.waitJob(spilled.jobId, {
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(spilledResult.status, "completed");
  assert.equal(
    Buffer.from(spilledResult.reply.result.base64, "base64").length,
    spillPdfBytes,
    "a result past SQLite's row limit reads back whole"
  );
  const spilledStored = storedJobResult(spilled.jobId);
  assert.ok(
    spilledStored || !process.env.HITHER_TEST_STATE,
    "a result past 1.9 MB is stored in R2"
  );
  if (local && process.env.HITHER_TEST_STATE) {
    await verifyMcpWakeupEvents({
      url,
      post,
      localSql,
      deviceId: device.deviceId,
      deviceToken,
      directory,
    });
  }
  const revokedJob = await computer.exportFile(bulkSource);
  const revokedReady = await computer.waitBulk(revokedJob.transferId, {
    timeoutMs: 120_000,
  });
  await post("/api/connect/cancel", credential.human, {});
  assert.equal((await fetch(revokedReady.downloadUrl)).status, 403);
  await post("/api/device/revoke", deviceToken, {});
  if (spilledStored) {
    assert.equal(
      storedJobResult(spilled.jobId),
      false,
      "removing the computer deletes its R2 job results"
    );
    console.log(
      "PASS: a queued result over 1.9 MB spills to R2, reads back whole, and is deleted with its computer"
    );
  }
  await assert.rejects(
    async () => another.read(path),
    (error) => error.code === "permission_required"
  );
  await post("/api/connect/cancel", credential.human, {});
  assert.deepEqual(
    await remote.devices(),
    [],
    "A revoked computer does not revoke the multi-computer agent identity"
  );
  console.log(
    JSON.stringify({
      bytes: bulkBytes.length,
      exportAcceptedMs,
      exportReadyMs,
      exportDownloadMs,
      importCompletedMs,
    })
  );
  console.log(
    "PASS: real Worker + D1 + DO + daemon + R2; 40 MB multipart export/import, empty files, ranged downloads, checksums, isolation, revocation/cancellation, SDK/MCP, existing tools"
  );
} finally {
  await mcp.close();
  if (daemon) {
    daemon.kill();
    await once(daemon, "exit");
  }
  await rm(directory, { recursive: true, force: true });
}

// A revoked agent must reconnect cleanly without inheriting old work.
/** A sessionId routes to its computer even when the agent has several. */
async function sessionsAcrossComputers(mcp, post, token, deviceId) {
  const pending = await post("/api/connect/request", token, {});
  const key = new URLSearchParams(new URL(pending.setupUrl).hash.slice(1)).get(
    "key"
  );
  const view = await post("/api/connect/view", key, {});
  const secondToken = randomBytes(32).toString("hex");
  const second = await post("/api/devices/register", null, {
    code: view.code,
    name: "Second computer",
    deviceToken: secondToken,
  });
  const terminal = async (args) => {
    const reply = await mcp.callTool({ name: "terminal", arguments: args });
    return { isError: reply.isError, body: JSON.parse(reply.content[0].text) };
  };
  try {
    const choose = await terminal({ action: "exec", command: "cat" });
    assert.equal(
      choose.body.error,
      "device_required",
      "exec without a session still needs a computer choice"
    );
    const started = await terminal({
      action: "exec",
      deviceId,
      command: "read line; printf 'got:%s' \"$line\"; sleep 120",
      yieldMs: 0,
    });
    const { sessionId } = started.body.result;
    assert.ok(sessionId.startsWith(`${deviceId}.`), sessionId);
    const written = await terminal({
      action: "write",
      sessionId,
      input: "hi\n",
      yieldMs: 5000,
    });
    assert.equal(
      written.body.result.stdout,
      "got:hi",
      "write with only sessionId reaches the session's computer"
    );
    for (const operation of ["shell.read", "shell.status"]) {
      const reply = await post("/api/invoke", token, {
        operation,
        args: { sessionId },
        requestId: crypto.randomUUID(),
      });
      assert.equal(
        reply.result.status,
        "running",
        `REST ${operation} with only sessionId reaches the session's computer`
      );
    }
    const mismatch = await terminal({
      action: "kill",
      deviceId: second.deviceId,
      sessionId,
    });
    assert.equal(mismatch.body.error, "session_device_mismatch");
    const response = await fetch(`${url}/api/invoke`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceId: second.deviceId,
        operation: "shell.status",
        args: { sessionId },
        requestId: crypto.randomUUID(),
      }),
    });
    assert.equal(
      response.status,
      400,
      "a deviceId that contradicts the sessionId is refused"
    );
    const killed = await terminal({ action: "kill", sessionId });
    assert.equal(
      killed.body.result.status,
      "killed",
      "kill with only sessionId reaches the session's computer"
    );
  } finally {
    await post("/api/device/revoke", secondToken, {});
  }
  console.log(
    "PASS: with two computers, terminal write, read, status and kill route by sessionId alone and refuse a contradicting deviceId"
  );
}

async function prepareReconnect(deviceToken, deviceId) {
  const sql = (command) =>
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
        command,
      ],
      { stdio: "pipe" }
    );
  const { token } = await oauthAgent(url, "", "Reconnect");
  const api = new Hither({ url, token });
  async function invitation(permissions) {
    const pending = await post("/api/connect/request", token, {});
    const human = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    if (permissions) {
      await post("/api/connect/permissions", human, {
        ...permissions,
      });
    }
    return (await post("/api/connect/view", human, {})).code;
  }
  const grant = async (code) => {
    const reply = await post("/api/devices/grant", deviceToken, { code });
    await recordLocalApprovals(url, deviceToken, helperState);
    return reply;
  };
  async function connectionId() {
    const { connections } = await post(
      "/api/device/connections",
      deviceToken,
      {}
    );
    return connections.find((c) => c.agentName === "Reconnect")?.grantId;
  }
  const revoke = async (grantId) =>
    await post("/api/device/connections/revoke", deviceToken, { grantId });

  await grant(await invitation());
  const oldId = await connectionId();
  const other = await post("/api/devices/register", null, {
    code: await invitation(),
    name: "other-computer",
    deviceToken: randomBytes(32).toString("hex"),
  });
  const queued = await api.queue(deviceId, "files.write", {
    path: join(directory, "revoked-queued.txt"),
    content: "must never run",
  });
  await post("/api/device/settings", deviceToken, { notifyAgents: false });
  await revoke(oldId);
  assert.deepEqual(
    (await api.devices()).map((d) => d.id),
    [other.deviceId],
    "A tray revoke ends one connection and keeps the agent's other computers"
  );
  await grant(
    await invitation({
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    })
  );
  const freshId = await connectionId();
  assert.ok(freshId, "The same agent reconnects after a tray revoke");
  assert.notEqual(freshId, oldId, "Reconnecting creates a new connection");
  assert.equal(
    (await post("/api/device/connections", deviceToken, {})).notifyAgents,
    false
  );
  await post("/api/device/settings", deviceToken, { notifyAgents: true });
  assert.equal(
    (await post("/api/device/connections", deviceToken, {})).notifyAgents,
    true
  );
  await assert.rejects(
    api.invoke(deviceId, "files.write", {
      path: join(directory, "read-only.txt"),
      content: "no",
    }),
    (error) => error.code === "device_operation_not_allowed",
    "The new connection has only the permissions chosen for it"
  );
  const duplicate = await invitation();
  await assert.rejects(
    grant(duplicate),
    /already_connected/,
    "A second approval is refused while the agent is connected"
  );
  await assert.rejects(
    post("/api/pairings/inspect", deviceToken, { code: duplicate }),
    /already_connected/,
    "The refusal comes before the person is asked to approve"
  );
  await revoke(freshId);
  const raced = await Promise.allSettled([grant(duplicate), grant(duplicate)]);
  assert.equal(
    raced.filter((r) => r.status === "fulfilled").length,
    1,
    "A refused code stays usable, and two concurrent approvals use it once"
  );
  const expiredId = await connectionId();
  sql(`UPDATE connections SET access_expires_at=1 WHERE id='${expiredId}'`);
  await grant(
    await invitation({
      read: "all",
      write: "all",
      terminal: "sandboxed",
      browser: false,
      mcp: false,
      desktop: false,
    })
  );
  const afterExpiry = await connectionId();
  assert.ok(
    afterExpiry && afterExpiry !== expiredId,
    "Reconnecting after expiry creates a new connection"
  );
  return {
    async verify() {
      const result = await api.waitJob(queued.jobId, {
        signal: AbortSignal.timeout(20_000),
      });
      assert.deepEqual(
        { status: result.status, error: result.error },
        { status: "failed", error: "permission_required" },
        "Work queued for a revoked connection never runs on the new one"
      );
      await assert.rejects(readFile(join(directory, "revoked-queued.txt")), {
        code: "ENOENT",
      });
      const byId = (a, b) => a.localeCompare(b);
      assert.deepEqual(
        (await api.devices()).map((d) => d.id).toSorted(byId),
        [deviceId, other.deviceId].toSorted(byId),
        "The agent holds both computers again"
      );
      await revoke(afterExpiry);
      console.log(
        "PASS: tray revoke then reconnect, fresh connection IDs and permissions, duplicate and concurrent approval, reconnect after expiry, old queued work refused"
      );
    },
  };
}

/**
 * An online call answers directly within its wait: 15 seconds for files.read,
 * 5 for everything else. A possible privacy prompt answers at once.
 */
async function directAnswerWaits(remote, deviceId, stateDirectory) {
  // File tools never open the state folder, so gated paths sit beside it.
  const slowRoot = `${stateDirectory}-slow-paths`;
  await mkdir(slowRoot, { recursive: true });
  const slowPath = join(slowRoot, "slow-read.txt");
  const gate = `${slowPath}.blocked`;
  await writeFile(slowPath, "read after eight seconds");
  await writeFile(gate, "test gate");
  const started = performance.now();
  // The delay is the behaviour under test: a read slower than 5 seconds.
  const [read] = await Promise.all([
    remote.invoke(deviceId, "files.read", { path: slowPath }),
    delay(8000).then(async () => await rm(gate)),
  ]);
  assert.equal(
    read.content,
    "read after eight seconds",
    "files.read answers directly after 8 seconds"
  );
  assert.ok(performance.now() - started >= 7500);
  await writeFile(gate, "test gate");
  const stat = await remote.invoke(deviceId, "files.stat", { path: slowPath });
  assert.ok(stat.jobId, "files.stat hands over to a job after 5 seconds");
  await rm(gate);
  assert.equal(
    (await remote.waitJob(stat.jobId, { signal: AbortSignal.timeout(20_000) }))
      .status,
    "completed"
  );
  const protectedRoot = `${stateDirectory}-protected-paths`;
  await mkdir(protectedRoot, { recursive: true });
  const blockedPath = join(protectedRoot, "Documents.txt");
  await writeFile(blockedPath, "after local approval");
  await writeFile(`${blockedPath}.blocked`, "test gate");
  const blockedStarted = performance.now();
  const blocked = await remote.invoke(deviceId, "files.read", {
    path: blockedPath,
  });
  assert.equal(blocked.status, "waiting_on_person");
  assert.ok(
    performance.now() - blockedStarted < 10_000,
    "a possible privacy prompt answers before the 15-second wait"
  );
  await rm(`${blockedPath}.blocked`);
  const approved = await remote.waitJob(blocked.jobId, {
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(approved.reply.result.content, "after local approval");
  console.log(
    "PASS: files.read answers directly for up to 15 seconds, files.stat becomes a job after 5, and waiting_on_person returns at once"
  );
  for (const root of [slowRoot, protectedRoot]) {
    await rm(root, { recursive: true, force: true });
  }
}
/** Test gates let a path under `<state>-slow-paths` or `<state>-protected-paths` hold a file call open. */
function helperEnv(stateDirectory) {
  return {
    ...process.env,
    HITHER_STATE_DIR: stateDirectory,
    HITHER_TEST_FILE_ACCESS: "1",
  };
}
function requestIdOf(jobId) {
  return jobId.slice(jobId.indexOf(".") + 1);
}
function storedJobResult(jobId) {
  try {
    execFileSync(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        "--config",
        "tests/support/wrangler.jsonc",
        "r2",
        "object",
        "get",
        `hither-local-bulk/job-results/${jobId}`,
        "--local",
        "--persist-to",
        process.env.HITHER_TEST_STATE,
        "--pipe",
      ],
      // The object itself comes back on stdout.
      { stdio: "pipe", maxBuffer: 64 * 1024 * 1024 }
    );
    return true;
  } catch {
    return false;
  }
}
async function fileCreated(directory, name) {
  return new Promise((resolve, reject) => {
    const watcher = watch(directory, (_event, filename) => {
      if (filename === name) {
        watcher.close();
        resolve();
      }
    });
    watcher.once("error", reject);
  });
}
async function queuedTerminalResults(remote, deviceId, stateDirectory, daemon) {
  const directory = await mkdtemp(join(tmpdir(), "hither-terminal-results-"));
  try {
    await exerciseQueuedTerminal(
      remote,
      deviceId,
      directory,
      stateDirectory,
      daemon
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
async function exerciseQueuedTerminal(
  remote,
  deviceId,
  directory,
  stateDirectory,
  daemon
) {
  const started = fileCreated(directory, "terminal-started");
  const release = join(directory, "terminal-release");
  const job = await remote.queue(deviceId, "shell.exec", {
    command: `printf start; touch '${directory}/terminal-started'; while [ ! -e '${release}' ]; do sleep 0.1; done; printf done; exit 7`,
    yieldMs: 1,
  });
  await started;
  assert.equal(
    (await remote.job(job.jobId)).status,
    "running",
    "Queued exec stays running beyond its yield handoff"
  );
  await writeFile(release, "");
  const result = await remote.waitJob(job.jobId, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(
    result.reply.result.exitCode,
    7,
    "Queued exec stores the final exit code rather than its yield handoff"
  );
  assert.match(
    result.reply.result.stdout,
    /start.*done/s,
    "Queued exec stores output produced after yielding"
  );
  const disconnectedStarted = fileCreated(directory, "disconnected-started");
  const disconnectedDone = fileCreated(directory, "disconnected-done");
  const noisy = await remote.queue(deviceId, "shell.exec", {
    command: `node -e 'process.stdout.write(String.fromCharCode(27).repeat(900000) + "BUILD FAILED"); process.exitCode = 1'`,
  });
  for (const read of [
    await remote.waitJob(noisy.jobId, { signal: AbortSignal.timeout(30_000) }),
    await remote.job(noisy.jobId),
  ]) {
    assert.equal(
      read.reply.result.exitCode,
      1,
      "Truncated build preserves failure exit code"
    );
    assert.equal(
      read.reply.result.status,
      "completed",
      "Truncated build preserves terminal status"
    );
    assert.equal(
      read.reply.result.truncated,
      true,
      "Agent sees output truncation"
    );
    assert.equal(
      read.reply.result.bytesDropped,
      900_012 - Buffer.byteLength(read.reply.result.stdout),
      "Agent sees actual bytes dropped by the cap"
    );
    assert.ok(
      read.reply.result.stdout.endsWith("BUILD FAILED"),
      "Truncation retains the error tail"
    );
  }
  console.log(
    "PASS: escaped queued terminal output preserves exit code, status and truncation through wait and status"
  );
  const reconnectJob = await remote.queue(deviceId, "shell.exec", {
    command: `printf before; touch '${directory}/disconnected-started'; while [ ! -e '${directory}/disconnected-release' ]; do sleep 0.1; done; printf after; touch '${directory}/disconnected-done'; exit 9`,
    yieldMs: 1,
  });
  await disconnectedStarted;
  const configPath = join(stateDirectory, "device.json");
  const configText = await readFile(configPath, "utf-8");
  const disconnected = waitForOutput(daemon, /ECONNREFUSED/);
  await writeFile(
    configPath,
    JSON.stringify({ ...JSON.parse(configText), url: "http://127.0.0.1:1" })
  );
  await disconnected;
  await writeFile(join(directory, "disconnected-release"), "");
  await disconnectedDone;
  const connected = waitForOutput(daemon, /Connected /);
  await writeFile(configPath, configText);
  await connected;
  const recovered = await remote.waitJob(reconnectJob.jobId, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(
    recovered.reply.result.exitCode,
    9,
    "Reconnect delivers the final exit code"
  );
  assert.match(
    recovered.reply.result.stdout,
    /before.*after/s,
    "Reconnect delivers output produced while disconnected"
  );
  const lostStarted = fileCreated(directory, "lost-started");
  const lostJob = await remote.queue(deviceId, "shell.exec", {
    command: `touch '${directory}/lost-started'; sleep 600`,
    yieldMs: 1,
  });
  await lostStarted;
  const exited = once(daemon, "exit");
  daemon.kill("SIGKILL");
  await exited;
  const restarted = spawn(helperExecutable, ["run"], {
    env: helperEnv(stateDirectory),
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Keep the suite's process owner responsible for final cleanup.
  return await finishRestart(restarted, remote, lostJob);
}
async function finishRestart(restarted, remote, lostJob) {
  daemon = restarted;
  await waitForOutput(restarted, /Connected /);
  const lost = await remote.waitJob(lostJob.jobId, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(lost.status, "failed", "Helper restart ends the queued exec");
  assert.equal(
    lost.error,
    "terminal_lost",
    "Helper restart reports terminal_lost"
  );
  assert.equal(lost.reply.result.status, "lost");
  assert.equal(lost.reply.result.exitCode, null);
  console.log(
    "PASS: queued terminal retains final output through reconnect and fails with terminal_lost after helper restart"
  );
}

async function verifyMcpWakeupEvents({
  url,
  post,
  localSql,
  deviceId,
  deviceToken,
  directory,
}) {
  const secret = `whsec_${randomBytes(32).toString("base64")}`;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const received = [];
  const waiters = [];
  const waitForWebhook = async (predicate, label) => {
    const existing = received.find(predicate);
    if (existing) {
      return existing;
    }
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for webhook: ${label}`)),
        20_000
      );
      waiters.push({ predicate, resolve, timer });
    });
  };
  const receiver = createHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      const webhookId =
        typeof req.headers["webhook-id"] === "string"
          ? req.headers["webhook-id"]
          : "";
      const timestamp =
        typeof req.headers["webhook-timestamp"] === "string"
          ? req.headers["webhook-timestamp"]
          : "";
      const sigHeader = String(req.headers["webhook-signature"] ?? "");
      const expected = `v1,${createHmac("sha256", key).update(`${webhookId}.${timestamp}.${raw}`).digest("base64")}`;
      if (
        !webhookId ||
        !timestamp ||
        !sigHeader.split(" ").includes(expected)
      ) {
        res.writeHead(401);
        res.end("bad signature");
        return;
      }
      const body = JSON.parse(raw);
      if (body.type === "verification") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ challenge: body.challenge }));
        return;
      }
      const entry = { webhookId, body, raw };
      received.push(entry);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(entry)) {
          clearTimeout(waiters[i].timer);
          waiters[i].resolve(entry);
          waiters.splice(i, 1);
        }
      }
      res.writeHead(204);
      res.end();
    });
  });
  receiver.listen(0, "127.0.0.1");
  await once(receiver, "listening");
  const hookPort = receiver.address().port;
  const hookUrl = `http://127.0.0.1:${hookPort}/webhook?token=e2e`;
  try {
    const eventAgent = await oauthAgent(url, "", "Webhook E2E");
    const ownerId = crypto.randomUUID();
    const agentRow = localSql(
      "SELECT id FROM agents WHERE name = 'Webhook E2E' ORDER BY created_at DESC LIMIT 1"
    )[0];
    localSql(
      `INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES('${ownerId}','Webhook Owner','${ownerId}@example.test',0,0)`
    );
    localSql(
      `UPDATE agents SET kind='account', account_id='${ownerId}', expires_at=NULL WHERE id='${agentRow.id}'`
    );
    const pending = await post("/api/connect/request", eventAgent.token, {});
    const human = new URLSearchParams(
      new URL(pending.setupUrl).hash.slice(1)
    ).get("key");
    const view = await post("/api/connect/view", human, {});

    const mcpCall = async (method, params) => {
      const response = await fetch(`${url}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${eventAgent.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": method,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      assert.equal(
        response.status,
        200,
        `${method} failed: ${response.status}`
      );
      const json = await response.json();
      assert.equal(
        json.error,
        undefined,
        `${method} RPC error: ${JSON.stringify(json.error)}`
      );
      return json.result;
    };

    const discovered = await mcpCall("server/discover", {});
    assert.deepEqual(
      discovered.capabilities.extensions?.["io.modelcontextprotocol/events"],
      {}
    );
    assert.deepEqual(discovered.capabilities.events, {});

    for (const name of [
      "connection.changed",
      "job.settled",
      "transfer.settled",
    ]) {
      const sub = await mcpCall("events/subscribe", {
        name,
        delivery: { url: hookUrl, secret },
      });
      assert.ok(sub.id.startsWith("sub_"));
    }

    // 1. connection.changed on local approval.
    const approvedWait = waitForWebhook(
      (e) =>
        e.body.name === "connection.changed" &&
        e.body.data.connectionId === pending.connectionId &&
        e.body.data.status === "active",
      "connection.changed active"
    );
    await post("/api/devices/grant", deviceToken, { code: view.code });
    await recordLocalApprovals(url, deviceToken, helperState);
    const approvedEvent = await approvedWait;
    assert.equal(approvedEvent.body.data.reason, "approved");
    assert.equal(approvedEvent.webhookId, approvedEvent.body.eventId);

    // 2. job.settled on queued job execution.
    const sampleFile = join(directory, "event-sample.txt");
    await writeFile(sampleFile, "wakeup-payload-secret-content");
    const eventClient = new Hither({ url, token: eventAgent.token });
    const queuedJob = await eventClient.queue(deviceId, "files.stat", {
      path: sampleFile,
    });
    const jobEvent = await waitForWebhook(
      (e) =>
        e.body.name === "job.settled" && e.body.data.jobId === queuedJob.jobId,
      "job.settled completed"
    );
    assert.equal(jobEvent.body.data.status, "completed");
    assert.equal(jobEvent.body.data.operation, "files.stat");
    assert.equal(jobEvent.body.data.errorCode, null);
    assert.ok(!jobEvent.raw.includes("local-test-daemon"));
    assert.ok(!jobEvent.raw.includes("event-sample.txt"));

    // 3. transfer.settled on export ready.
    const eventComputer = await eventClient.device(deviceId);
    const exported = await eventComputer.exportFile(sampleFile);
    const transferEvent = await waitForWebhook(
      (e) =>
        e.body.name === "transfer.settled" &&
        e.body.data.transferHandle === exported.transferId &&
        e.body.data.status === "ready",
      "transfer.settled ready"
    );
    assert.equal(transferEvent.body.data.direction, "export");
    assert.ok(!transferEvent.raw.includes("downloadUrl"));
    assert.ok(!transferEvent.raw.includes("event-sample.txt"));

    // 4. Refresh returns deliveryStatus.active === true.
    const refreshed = await mcpCall("events/subscribe", {
      name: "job.settled",
      delivery: { url: hookUrl, secret },
    });
    assert.equal(refreshed.deliveryStatus?.active, true);
    assert.ok(refreshed.deliveryStatus?.lastDeliveryAt);

    // 5. Unsubscribe stops job.settled deliveries.
    await mcpCall("events/unsubscribe", {
      name: "job.settled",
      delivery: { url: hookUrl },
    });

    // 6. Cancel connection -> connection.changed ended delivered.
    const endedWait = waitForWebhook(
      (e) =>
        e.body.name === "connection.changed" &&
        e.body.data.connectionId === pending.connectionId &&
        e.body.data.status === "ended",
      "connection.changed ended"
    );
    await post("/api/connect/cancel", human, {});
    await endedWait;
    console.log(
      "PASS: MCP wakeup events end-to-end (verification, connection.changed, job.settled, transfer.settled, refresh, unsubscribe)"
    );
  } finally {
    receiver.close();
    await once(receiver, "close");
  }
}
