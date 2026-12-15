import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import { test } from "vite-plus/test";

import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("console", async () => {
  const fixture = await workerFixture();
  const {
    db,
    env,
    fetch: backend,
    helperProtocolVersion,
    DeviceConnection,
    consoleRoute,
    consoleSnapshot,
  } = fixture;
  const helpers = agentFixture(fixture, "https://console.fixture.test");
  const a = randomUUID();
  const b = randomUUID();
  const origin = "https://console.fixture.test";
  for (const id of [a, b]) {
    db.prepare(
      "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)"
    ).run(id, "Owner", `${id}@example.test`, Date.now(), Date.now());
  }
  env.ADMIN_TOKEN = randomBytes(32).toString("hex");
  const revocations = [];
  const connectedAt = Date.UTC(2026, 10, 1);
  env.DEVICES = {
    getByName: () => ({
      revokeSessions: async (authority) => {
        revocations.push(authority);
      },
      presence: async () => ({ online: true, connectedAt }),
      executeOperation: async (call) =>
        JSON.stringify({
          id: call.id,
          ok: true,
          result: { policy: call.policy },
        }),
    }),
  };
  async function api(path, data, key) {
    const response = await backend(origin + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(data),
    });
    return { status: response.status, ...(await response.json()) };
  }
  async function act(action, data = {}, owner = a, requestOrigin = origin) {
    const response = await consoleRoute(
      new Request(`${origin}/api/console/${action}`, {
        method: "POST",
        headers: { Origin: requestOrigin, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
      env,
      owner
    );
    return await response.json();
  }
  async function device(owner = a) {
    const request = await act("enrollment", {}, owner);
    const token = randomBytes(32).toString("hex");
    const inspect = await api("/api/enrollment/inspect", {
      code: request.code,
    });
    assert.equal(inspect.status, 200);
    const claim = await api("/api/enrollment/confirm", {
      code: request.code,
      name: "Test laptop",
      deviceToken: token,
    });
    assert.equal(claim.status, 201);
    assert.equal(
      (
        await api("/api/enrollment/confirm", {
          code: request.code,
          name: "Replay",
          deviceToken: token,
        })
      ).status,
      404
    );
    return { id: claim.deviceId, token };
  }
  const expired = await act("enrollment");
  db.prepare("UPDATE device_enrollments SET expires_at=0 WHERE id=?").run(
    expired.id
  );
  assert.equal(
    (
      await api("/api/enrollment/confirm", {
        code: expired.code,
        name: "Expired",
        deviceToken: randomBytes(32).toString("hex"),
      })
    ).status,
    404
  );
  const d1 = await device();
  const d2 = await device();
  const other = await device(b);
  const credential = await helpers.account("Muse", a);
  const secondCredential = await helpers.account("Poke", a);
  const folder = await act("folder", {
    deviceId: d1.id,
    name: "Receipts",
    path: "~/Documents/Receipts",
  });
  const blocked = await act("folder", {
    deviceId: d1.id,
    name: "Private",
    path: "~/Documents/Receipts/private",
  });
  const permissions = {
    permissions: {
      read: "selected",
      write: "off",
      terminal: "sandboxed",
      browser: false,
      mcp: false,
      desktop: false,
    },
    allow: [folder.id],
    block: [blocked.id],
  };
  async function approve(credential, device, settings) {
    const pending = await helpers.connect(credential.token);
    assert.equal(
      (
        await helpers.api("/api/devices/grant", device.token, {
          code: pending.code,
        })
      ).status,
      201
    );
    await act("permissions", { grantId: pending.connectionId, ...settings });
    return { grantId: pending.connectionId };
  }
  const grant = await approve(credential, d1, permissions);
  const grant2 = await approve(credential, d2, {
    permissions: {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
    allow: [],
    block: [],
  });
  const secondGrant = await approve(secondCredential, d1, permissions);
  db.prepare("UPDATE connections SET created_at=? WHERE id=?").run(
    Date.UTC(2020, 0, 1),
    grant.grantId
  );
  const insertHistory = db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,ended_reason,ended_at,created_at,requested_permissions,permissions) SELECT ?,agent_id,device_id,'ended','revoked',?,?,requested_permissions,permissions FROM connections WHERE id=?"
  );
  const historyIds = Array.from({ length: 200 }, () => randomUUID());
  for (const id of historyIds) {
    insertHistory.run(id, Date.now(), Date.UTC(2026, 0, 1), grant.grantId);
  }
  const pendingForDashboard = await helpers.connect(secondCredential.token);
  const expiresAt = Date.now() + 60_000;
  db.prepare("UPDATE agents SET event_webhooks_json = ? WHERE id = ?").run(
    JSON.stringify([
      { host: "notify.example", expiresAt },
      { host: "expired.example", expiresAt: 0 },
    ]),
    credential.agentId
  );
  const snapshotWithHistory = await consoleSnapshot(env, a);
  assert.deepEqual(
    snapshotWithHistory.agents.find((agent) => agent.id === credential.agentId)
      .webhooks,
    [{ host: "notify.example", count: 1, expiresAt }]
  );
  assert.ok(
    snapshotWithHistory.grants.some(
      (g) => g.id === pendingForDashboard.connectionId
    ),
    "A live pending connection remains visible"
  );
  assert.ok(
    snapshotWithHistory.grants.some((g) => g.id === grant.grantId),
    "An older live connection remains visible after 200 ended connections"
  );
  assert.deepEqual(
    snapshotWithHistory.grants
      .filter((g) => historyIds.includes(g.id))
      .map((g) => g.id),
    historyIds.toSorted().toReversed(),
    "Tied history is ordered by descending ID"
  );
  await act("permissions", {
    grantId: grant.grantId,
    ...permissions,
    permissions: {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
  });
  assert.deepEqual(
    JSON.parse(
      db
        .prepare("SELECT permissions FROM connections WHERE id=?")
        .get(grant.grantId).permissions
    ),
    {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
    "The visible connection's permissions remain editable"
  );
  const storedPermissions = () =>
    JSON.parse(
      db
        .prepare("SELECT permissions FROM connections WHERE id=?")
        .get(grant.grantId).permissions
    );
  const everything = {
    read: "all",
    write: "all",
    terminal: "full",
    browser: true,
    mcp: true,
    desktop: true,
  };
  db.prepare(
    `UPDATE connections SET requested_permissions='{"read": "all","write": "off","terminal":"off","browser":false,"mcp":false}' WHERE id=?`
  ).run(grant.grantId);
  await act("permissions", {
    grantId: grant.grantId,
    ...permissions,
    permissions: everything,
  });
  assert.deepEqual(
    storedPermissions(),
    everything,
    "The owner can grant more than the agent asked for"
  );
  db.prepare("UPDATE connections SET access_expires_at=? WHERE id=?").run(
    Date.now() + 3_600_000,
    grant.grantId
  );
  await act("permissions", {
    grantId: grant.grantId,
    ...permissions,
    permissions: everything,
  });
  assert.deepEqual(
    storedPermissions(),
    { ...everything, terminal: "sandboxed", mcp: false, desktop: false },
    "Temporary access stays sandboxed and without MCP"
  );
  db.prepare("UPDATE connections SET access_expires_at=NULL WHERE id=?").run(
    grant.grantId
  );
  await act("permissions", { grantId: grant.grantId, ...permissions });
  const invoke = async (deviceId, operation) =>
    api(
      "/api/invoke",
      {
        deviceId,
        operation,
        args:
          operation === "shell.exec"
            ? { command: "true" }
            : { path: "~/Documents/Receipts/a.txt" },
        requestId: randomUUID(),
      },
      credential.token
    );
  db.prepare("UPDATE devices SET protocol=?").run(helperProtocolVersion);
  assert.equal((await invoke(d1.id, "files.read")).status, 200);
  assert.equal((await invoke(d2.id, "files.read")).status, 200);
  assert.equal((await invoke(other.id, "files.read")).status, 403);
  assert.equal((await invoke(d1.id, "files.write")).status, 400); // Missing content fails before permission checks.
  const namespace = env.DEVICES;
  const attachment = {
    protocol: helperProtocolVersion - 1,
    connectedAt: Date.now(),
  };
  const delivered = [];
  const socket = {
    deserializeAttachment: () => attachment,
    send(frame) {
      const call = JSON.parse(frame);
      if (!call.operation) {
        return;
      }
      delivered.push(call);
      void broker.webSocketMessage(
        socket,
        JSON.stringify({
          id: call.id,
          ok: true,
          result: { policy: call.policy },
        })
      );
    },
  };
  const broker = new DeviceConnection({ getWebSockets: () => [socket] }, env);
  env.DEVICES = {
    getByName: (id) => (id === d1.id ? broker : namespace.getByName(id)),
  };
  for (const operation of ["shell.exec", "files.read"]) {
    const legacy = await invoke(d1.id, operation);
    assert.equal(
      legacy.status,
      409,
      "an old socket protocol refuses dispatch despite current D1 metadata"
    );
    assert.equal(legacy.error, "helper_upgrade_required");
  }
  assert.equal(delivered.length, 0, "old helpers receive no operations");
  attachment.protocol = helperProtocolVersion;
  db.prepare("UPDATE devices SET protocol=7 WHERE id=?").run(d1.id);
  const staleMetadata = await invoke(d1.id, "shell.exec");
  assert.equal(
    staleMetadata.status,
    200,
    "Stored protocol metadata does not override the connected broker readiness"
  );
  db.prepare("UPDATE devices SET protocol=? WHERE id=?").run(
    helperProtocolVersion,
    d1.id
  );
  const reply = await invoke(d1.id, "shell.exec");
  assert.equal(reply.status, 200);
  assert.equal(
    reply.result.policy.permissions.terminal,
    "sandboxed",
    "Terminal is sandboxed"
  );
  assert.deepEqual(reply.result.policy.allow, ["~/Documents/Receipts"]);
  assert.deepEqual(reply.result.policy.block, ["~/Documents/Receipts/private"]);
  assert.equal(
    delivered.length,
    2,
    "the current helper receives both Terminal commands"
  );
  env.DEVICES = namespace;
  await act("permissions", {
    grantId: grant.grantId,
    ...permissions,
    permissions: {
      read: "all",
      write: "off",
      terminal: "sandboxed",
      browser: false,
      mcp: true,
      desktop: false,
    },
  });
  const mcpConsent = await api(
    "/api/invoke",
    {
      deviceId: d1.id,
      operation: "mcp.servers",
      args: {},
      requestId: randomUUID(),
    },
    credential.token
  );
  assert.equal(
    mcpConsent.status,
    200,
    "Signed-in computer owner can explicitly enable MCP on lasting access"
  );
  revocations.length = 0;
  await act("device", {
    deviceId: d1.id,
    permissions: {
      read: "all",
      write: "off",
      terminal: "off",
      browser: false,
      mcp: false,
      desktop: false,
    },
  });
  assert.deepEqual(
    revocations,
    [undefined],
    "Device-wide limits revoke all running work"
  );
  assert.equal((await invoke(d1.id, "shell.exec")).status, 403);
  await assert.rejects(
    async () =>
      act(
        "device",
        {
          deviceId: d1.id,
          permissions: {
            read: "all",
            write: "off",
            terminal: "off",
            browser: false,
            mcp: false,
            desktop: false,
          },
        },
        b
      ),
    /device_not_found/
  );
  await assert.rejects(
    async () =>
      act("permissions", { grantId: grant.grantId, ...permissions }, b),
    /connection_not_found/
  );
  await assert.rejects(
    async () =>
      act("permissions", { grantId: grant.grantId, ...permissions }, b),
    /connection_not_found/
  );
  await assert.rejects(
    async () => act("permissions", { grantId: grant2.grantId, ...permissions }),
    /folder_not_on_device/
  );
  await assert.rejects(
    async () => act("agent", { name: "CSRF" }, a, "https://attacker.test"),
    /origin_required/
  );
  const ownership = await act("enrollment", {}, b);
  assert.equal(
    (
      await api(
        "/api/enrollment/confirm",
        { code: ownership.code, name: "Wrong owner" },
        d1.token
      )
    ).status,
    403
  );
  db.prepare("UPDATE devices SET protocol=1 WHERE id=?").run(d1.id);
  assert.equal(
    (await invoke(d1.id, "files.read")).status,
    200,
    "File dispatch also ignores stale stored protocol metadata"
  );
  db.prepare("UPDATE devices SET protocol=2 WHERE id=?").run(d1.id);
  db.prepare("UPDATE connections SET extension_requested_at=? WHERE id=?").run(
    Date.now(),
    grant.grantId
  );
  await act("disconnect", { grantId: grant.grantId });
  assert.equal(
    db
      .prepare("SELECT extension_requested_at FROM connections WHERE id=?")
      .get(grant.grantId).extension_requested_at,
    null,
    "Disconnecting a connection clears the pending extension request"
  );
  const endedFolders = db
    .prepare(
      "SELECT * FROM connection_folders WHERE connection_id=? ORDER BY folder_id"
    )
    .all(grant.grantId);
  await assert.rejects(
    act("permissions", { grantId: grant.grantId, ...permissions }),
    /connection_inactive/,
    "Dashboard edits cannot change an ended connection"
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT * FROM connection_folders WHERE connection_id=? ORDER BY folder_id"
      )
      .all(grant.grantId),
    endedFolders
  );
  assert.equal((await invoke(d1.id, "files.read")).status, 403);
  assert.equal((await invoke(d2.id, "files.read")).status, 200);
  await act("revoke-agent", { agentId: credential.agentId });
  assert.equal((await invoke(d2.id, "files.read")).status, 401);
  const insertExpired = db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,ended_reason,ended_at,approved_at,access_expires_at,created_at,requested_permissions,permissions) SELECT ?,agent_id,device_id,'ended','expired',?,?,?,?,requested_permissions,permissions FROM connections WHERE id=?"
  );
  const expiredAt = (ago) => {
    const id = randomUUID();
    const at = Date.now() - ago;
    insertExpired.run(id, at, at - 3_600_000, at, at, secondGrant.grantId);
    return id;
  };
  const graceId = expiredAt(60_000);
  const pastGraceId = expiredAt(13 * 3_600_000);
  revocations.length = 0;
  await assert.rejects(
    async () => act("disconnect-device", { deviceId: d1.id }, b),
    /device_not_found/
  );
  assert.deepEqual(revocations, [], "A non-owner revokes nothing");
  assert.deepEqual(await act("disconnect-device", { deviceId: d1.id }), {
    revoked: 2,
  });
  assert.deepEqual(
    revocations,
    [undefined],
    "Disconnecting a computer revokes its sessions in one device-wide call"
  );
  const status = db.prepare(
    "SELECT status, ended_reason FROM connections WHERE id=?"
  );
  assert.equal(status.get(secondGrant.grantId).status, "ended");
  assert.equal(
    status.get(graceId).ended_reason,
    "revoked",
    "An expired connection still in its extension grace period cannot be extended back"
  );
  assert.equal(
    status.get(pastGraceId).ended_reason,
    "expired",
    "A connection past its grace period keeps its history"
  );
  revocations.length = 0;
  assert.deepEqual(await act("disconnect-device", { deviceId: d1.id }), {
    revoked: 0,
  });
  assert.deepEqual(
    revocations,
    [undefined],
    "A retry after an interrupted revoke still drops the computer's sessions"
  );
  const mine = await consoleSnapshot(env, a);
  const theirs = await consoleSnapshot(env, b);
  assert.ok(
    mine.devices.every((d) => d.online && d.connected_at === connectedAt),
    "The console reports when each online helper connected"
  );
  assert.equal(mine.devices.length, 2);
  assert.equal(theirs.devices.length, 1);
  assert.equal(mine.agents.length, 2);
  assert.equal(theirs.agents.length, 0);
  assert.ok(!JSON.stringify(mine).includes(credential.token));
  assert.equal(
    "activity" in mine,
    false,
    "The snapshot asks no computer for history; Home and Activity load it"
  );

  // History: one row per call, paged so a burst of reads can't hide an
  // earlier change, scoped like the snapshot on a shared computer.
  const rival = randomUUID();
  db.prepare(
    "INSERT INTO agents(id,account_id,kind,name,created_at) VALUES(?,?,'account','Rival',0)"
  ).run(rival, b);
  db.prepare(
    "INSERT INTO connections(id,agent_id,device_id,status,ended_reason,ended_at,created_at,requested_permissions,permissions) SELECT ?,?,device_id,'ended','revoked',?,0,requested_permissions,permissions FROM connections WHERE id=?"
  ).run(randomUUID(), rival, Date.now(), grant.grantId);
  const sharedLog = env.DEVICES.getByName(d1.id).ctx.storage.sql;
  const seedCall = (id, agentId, operation, status, startedAt) =>
    sharedLog.exec(
      "INSERT INTO calls(id,agent_id,operation,kind,status,started_at,finished_at) VALUES(?,?,?,'direct',?,?,?)",
      `${d1.id}.${id}`,
      agentId,
      operation,
      status,
      startedAt,
      startedAt + 40
    );
  const base = Date.now() - 3_600_000;
  seedCall(
    "expired-write",
    credential.agentId,
    "files.write",
    "completed",
    base - 31 * 86_400_000
  );
  seedCall("the-write", credential.agentId, "files.write", "completed", base);
  seedCall("rival-read", rival, "files.read", "completed", base + 1);
  for (let i = 0; i < 40; i++) {
    seedCall(
      `read-${i}`,
      credential.agentId,
      "files.read",
      "completed",
      base + 1000 + i
    );
  }
  async function history(owner) {
    const entries = [];
    let before = null;
    let pages = 0;
    do {
      const query = before
        ? `?before=${encodeURIComponent(`${before.at}:${before.id}`)}`
        : "";
      const response = await consoleRoute(
        new Request(`${origin}/api/console/activity${query}`),
        env,
        owner
      );
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.ok(page.entries.length <= 30, "Pages stay bounded");
      entries.push(...page.entries);
      before = page.next;
      pages++;
    } while (before && pages < 10);
    return { entries, pages };
  }
  const ownerHistory = await history(a);
  const onShared = ownerHistory.entries.filter((e) => e.device_id === d1.id);
  assert.ok(ownerHistory.pages > 1, "A burst of reads spills onto older pages");
  assert.equal(
    new Set(ownerHistory.entries.map((e) => `${e.device_id}:${e.id}`)).size,
    ownerHistory.entries.length,
    "Paging repeats no call"
  );
  assert.deepEqual(
    ownerHistory.entries.map((e) => Date.parse(e.started_at)),
    ownerHistory.entries
      .map((e) => Date.parse(e.started_at))
      .toSorted((x, y) => y - x),
    "History is newest first across computers"
  );
  assert.equal(
    onShared.filter((e) => e.id.startsWith("read-")).length,
    40,
    "Every read stays its own record"
  );
  const theWrite = onShared.find((e) => e.id === "the-write");
  assert.ok(theWrite, "The change behind the burst stays reachable");
  assert.equal(theWrite.agent_id, credential.agentId);
  assert.equal(theWrite.status, "completed");
  assert.equal(
    Date.parse(theWrite.finished_at) - Date.parse(theWrite.started_at),
    40
  );
  assert.ok(
    !onShared.some((e) => e.id === "expired-write"),
    "Calls past retention stay hidden even before cleanup runs"
  );
  assert.ok(
    onShared.some((e) => e.id === "rival-read" && e.agent_id === rival),
    "The computer's owner sees another account's agent on it"
  );
  for (const entry of ownerHistory.entries) {
    assert.deepEqual(
      Object.keys(entry).filter(
        (key) =>
          ![
            "id",
            "jobId",
            "device_id",
            "agent_id",
            "operation",
            "status",
            "started_at",
            "finished_at",
          ].includes(key)
      ),
      [],
      "History carries no arguments, paths or output"
    );
  }
  // A large account must still see only its own agents on a shared machine.
  for (let i = 0; i < 100; i++) {
    db.prepare(
      "INSERT INTO agents(id,account_id,kind,name,created_at) VALUES(?,?,'account',?,1)"
    ).run(randomUUID(), b, `Agent ${i}`);
  }
  const rivalHistory = await history(b);
  assert.deepEqual(
    rivalHistory.entries
      .filter((e) => e.device_id === d1.id)
      .map((e) => e.agent_id),
    [rival],
    "On a computer it doesn't manage, an account sees only its own agents"
  );
  await assert.rejects(
    async () =>
      await consoleRoute(
        new Request(`${origin}/api/console/activity?before=nonsense`),
        env,
        a
      ),
    { message: "invalid_cursor", status: 400 },
    "A malformed cursor is refused, not read as the first page"
  );
  console.log(
    "PASS: socket protocol gates dispatch independently of D1 metadata; live connections remain visible and editable alongside capped, ordered history; account isolation, enrollment, permissions, revocation and disconnecting a computer's agents; paged, private, shared-computer-scoped activity"
  );
  db.close();
});
