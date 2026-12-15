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
  const storedFolders = () =>
    db
      .prepare(
        "SELECT folder_id, mode FROM connection_folders WHERE connection_id=? ORDER BY folder_id"
      )
      .all(grant.grantId);
  const foldersBefore = storedFolders();
  const before = storedPermissions();
  await assert.rejects(
    act("permissions", {
      grantId: grant.grantId,
      permissions: everything,
      allow: [],
      block: [],
    }),
    (error) => error.message === "local_approval_required",
    "The account can never widen past what the machine approved"
  );
  assert.deepEqual(storedPermissions(), before);
  assert.deepEqual(
    storedFolders(),
    foldersBefore,
    "A refused edit keeps folders"
  );
  const approvedAtMachine = JSON.parse(
    db
      .prepare("SELECT approved_permissions FROM connections WHERE id=?")
      .get(grant.grantId).approved_permissions
  );
  assert.equal(approvedAtMachine.terminal, "sandboxed");
  // An edit that updates no row also writes no folders.
  await assert.rejects(
    act("permissions", {
      grantId: historyIds[0],
      ...permissions,
    }),
    (error) => error.message === "connection_inactive"
  );
  assert.deepEqual(
    db
      .prepare("SELECT * FROM connection_folders WHERE connection_id=?")
      .all(historyIds[0]),
    []
  );
  // Stored JSON in another key order still matches field by field.
  db.prepare("UPDATE connections SET approved_permissions=? WHERE id=?").run(
    JSON.stringify(
      Object.fromEntries(Object.entries(approvedAtMachine).toReversed())
    ),
    grant.grantId
  );
  await act("permissions", { grantId: grant.grantId, ...permissions });
  assert.deepEqual(storedPermissions(), permissions.permissions);
  // A machine change in another key order is not a stale write.
  const machineChange = await api(
    "/api/device/connections/permissions",
    {
      grantId: grant.grantId,
      permissions: { ...permissions.permissions, read: "all" },
      expectedPermissions: Object.fromEntries(
        Object.entries(storedPermissions()).toReversed()
      ),
    },
    d1.token
  );
  assert.equal(machineChange.status, 200, JSON.stringify(machineChange));
  assert.equal(storedPermissions().read, "all");
  const staleMachine = await api(
    "/api/device/connections/permissions",
    {
      grantId: grant.grantId,
      permissions: permissions.permissions,
      expectedPermissions: permissions.permissions,
    },
    d1.token
  );
  assert.equal(staleMachine.error, "connection_permissions_changed");
  assert.equal(
    storedPermissions().read,
    "all",
    "A stale change writes nothing"
  );
  // Approving at the machine keeps the folder rules in force, as paths. The
  // account may narrow them, never allow a folder outside them or lift one
  // of their blocks, whatever saved folder IDs it names.
  const narrowed = await api(
    "/api/device/connections/permissions",
    {
      grantId: grant.grantId,
      permissions: permissions.permissions,
      expectedPermissions: storedPermissions(),
    },
    d1.token
  );
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed));
  const approvedFolders = () =>
    JSON.parse(
      db
        .prepare("SELECT approved_folders FROM connections WHERE id=?")
        .get(grant.grantId).approved_folders
    );
  assert.deepEqual(approvedFolders(), {
    allow: ["~/Documents/Receipts"],
    block: ["~/Documents/Receipts/private"],
  });
  const listed = await api("/api/device/connections", {}, d1.token);
  assert.deepEqual(
    listed.connections.find((c) => c.grantId === grant.grantId).folders,
    approvedFolders(),
    "the helper records the rules it lists"
  );
  const documents = await act("folder", {
    deviceId: d1.id,
    name: "Documents",
    path: "~/Documents",
  });
  const taxes = await act("folder", {
    deviceId: d1.id,
    name: "Taxes",
    path: "~/Documents/Receipts/taxes",
  });
  const sibling = await act("folder", {
    deviceId: d1.id,
    name: "Receipts copy",
    path: "~/Documents/Receipts-old",
  });
  for (const [allow, block, why] of [
    [[documents.id], [blocked.id], "a wider allowed folder"],
    [[sibling.id], [blocked.id], "a folder that only shares a prefix"],
    [[folder.id], [], "a lifted block"],
    [[folder.id], [taxes.id], "a block moved elsewhere"],
  ]) {
    await assert.rejects(
      act("permissions", {
        grantId: grant.grantId,
        permissions: permissions.permissions,
        allow,
        block,
      }),
      (error) => error.message === "local_approval_required",
      why
    );
  }
  assert.deepEqual(storedFolders(), foldersBefore, "refusals write nothing");
  await act("permissions", {
    grantId: grant.grantId,
    permissions: permissions.permissions,
    allow: [taxes.id],
    block: [blocked.id, documents.id],
  });
  await act("permissions", { grantId: grant.grantId, ...permissions });
  assert.deepEqual(storedFolders(), foldersBefore, "narrow, then restore");
  // Approval at the machine raises the maximum; the account can then use it.
  db.prepare("UPDATE connections SET approved_permissions=? WHERE id=?").run(
    JSON.stringify(everything),
    grant.grantId
  );
  await act("permissions", {
    grantId: grant.grantId,
    ...permissions,
    permissions: everything,
  });
  assert.deepEqual(storedPermissions(), everything);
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
  // The Worker compares the folder rules it sends with the approved paths, so
  // rules changed outside the account's checked edit stop the grant instead.
  const tampered = [
    [
      "UPDATE device_folders SET path='~' WHERE id=?",
      folder.id,
      "UPDATE device_folders SET path='~/Documents/Receipts' WHERE id=?",
      "an allowed folder's path moved wider",
    ],
    [
      "DELETE FROM connection_folders WHERE folder_id=?",
      blocked.id,
      `INSERT INTO connection_folders(connection_id,folder_id,mode) VALUES('${grant.grantId}',?,'block')`,
      "a block removed",
    ],
  ];
  db.prepare("UPDATE connections SET approved_permissions=? WHERE id=?").run(
    JSON.stringify(permissions.permissions),
    grant.grantId
  );
  assert.equal((await invoke(d1.id, "files.read")).status, 200);
  for (const [change, id, undo, why] of tampered) {
    db.prepare(change).run(id);
    assert.notEqual((await invoke(d1.id, "files.read")).status, 200, why);
    db.prepare(undo).run(id);
  }
  assert.equal((await invoke(d1.id, "files.read")).status, 200);
  db.prepare("UPDATE connections SET approved_permissions=? WHERE id=?").run(
    JSON.stringify(everything),
    grant.grantId
  );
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

test("same-account sharing", async () => {
  const fixture = await workerFixture();
  const {
    db,
    env,
    fetch: backend,
    helperProtocolVersion,
    consoleRoute,
    consoleSnapshot,
  } = fixture;
  const origin = "https://sharing.fixture.test";
  const agents = agentFixture(fixture, origin);
  const owner = randomUUID();
  const stranger = randomUUID();
  for (const id of [owner, stranger]) {
    db.prepare(
      "INSERT INTO auth_user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)"
    ).run(id, "Owner", `${id}@example.test`, Date.now(), Date.now());
  }
  const revocations = [];
  env.DEVICES = {
    getByName: () => ({
      revokeSessions: async (authority) => {
        revocations.push(authority);
      },
      readiness: async () => "ready",
      presence: async () => ({ online: true, connectedAt: Date.now() }),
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
      method: data ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, ...(await response.json()) };
  }
  async function act(action, data, account = owner) {
    const response = await consoleRoute(
      new Request(`${origin}/api/console/${action}`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
      env,
      account
    );
    return await response.json();
  }
  const none = {
    read: "off",
    write: "off",
    terminal: "off",
    browser: false,
    desktop: false,
    mcp: false,
  };
  const limit = { ...none, read: "all", terminal: "sandboxed", mcp: true };
  const notes = { id: "notes-1", name: "Notes" };
  async function enroll(account, limits) {
    const sharing = limits && { folders: { allow: [], block: [] }, ...limits };
    const request = await act("enrollment", {}, account);
    const inspect = await api("/api/enrollment/inspect", {
      code: request.code,
    });
    assert.equal(inspect.accountId, account);
    const token = randomBytes(32).toString("hex");
    const confirm = async (extra) =>
      await api("/api/enrollment/confirm", {
        code: request.code,
        name: "Shared laptop",
        deviceToken: token,
        ...extra,
      });
    if (sharing) {
      const other = account === owner ? stranger : owner;
      assert.equal(
        (await confirm({ sharing: { ...sharing, account: other } })).error,
        "sharing_account_mismatch",
        "A machine's limit only ever names the account it joins"
      );
    }
    const claim = await confirm(
      sharing ? { sharing: { ...sharing, account } } : {}
    );
    assert.equal(claim.status, 201, JSON.stringify(claim));
    return { id: claim.deviceId, token };
  }
  const shared = await enroll(owner, {
    revision: 1,
    permissions: limit,
    mcpServers: [notes],
  });
  const plain = await enroll(owner);
  const theirs = await enroll(stranger, {
    revision: 1,
    permissions: limit,
    mcpServers: [],
  });
  db.prepare("UPDATE devices SET protocol=?").run(helperProtocolVersion);

  const pick = (device, fields = {}, revision = 1) => ({
    [`machine:${device.id}`]: "on",
    [`revision:${device.id}`]: String(revision),
    ...fields,
  });
  const chosen = { [`read:${shared.id}`]: "all", [`mcp:${shared.id}`]: "on" };
  let machines;
  const agent = await agents.account(
    "Remote agent",
    owner,
    null,
    async (page, submit) => {
      machines = page.machines;
      for (const [fields, error] of [
        [
          pick(shared, { [`write:${shared.id}`]: "all" }),
          "exceeds_machine_limit",
        ],
        [
          pick(shared, { [`terminal:${shared.id}`]: "full" }),
          "exceeds_machine_limit",
        ],
        [
          pick(shared, { ...chosen, [`server:${shared.id}:payroll-2`]: "on" }),
          "exceeds_machine_limit",
        ],
        [pick(shared, chosen, 0), "machine_limit_changed"],
        [pick(shared), "invalid_machine_selection"],
        [pick(plain, { [`read:${plain.id}`]: "all" }), "machine_not_shared"],
        [pick(theirs, { [`read:${theirs.id}`]: "all" }), "machine_not_shared"],
      ]) {
        const refused = await submit(fields);
        assert.notEqual(refused.status, 303, error);
        assert.match(await refused.text(), new RegExp(error), error);
      }
      const accepted = await submit(
        pick(shared, { ...chosen, [`server:${shared.id}:${notes.id}`]: "on" })
      );
      assert.equal(
        (await submit({})).status !== 303,
        true,
        "A Connect screen is answered once"
      );
      return accepted;
    }
  );
  assert.deepEqual(
    machines.map((m) => [m.deviceId, m.revision, m.permissions, m.mcpServers]),
    [[shared.id, 1, limit, [notes]]],
    "The Connect screen offers only this account's machines that share"
  );
  const remote = db
    .prepare("SELECT * FROM connections WHERE agent_id=?")
    .get(agent.agentId);
  assert.equal(remote.device_id, shared.id);
  assert.equal(remote.trust_revision, 1);
  assert.deepEqual(JSON.parse(remote.mcp_servers), [notes.id]);
  const granted = { ...none, read: "all", mcp: true };
  assert.deepEqual(JSON.parse(remote.permissions), granted);
  const invoke = async (token = agent.token) =>
    await api(
      "/api/invoke",
      {
        deviceId: shared.id,
        operation: "files.read",
        args: { path: "~/a.txt" },
        requestId: randomUUID(),
      },
      token
    );
  const policy = (await invoke()).result.policy;
  assert.deepEqual(policy.trust, { account: owner, revision: 1 });
  assert.deepEqual(policy.mcpServers, [notes.id]);
  assert.deepEqual(policy.permissions, granted);

  // Signing the same app in again goes straight back to it, as OAuth does,
  // until the account asks for the Connect screen on purpose.
  let shown = null;
  const signIn = async () => {
    shown = null;
    return await agents.account(
      "Remote agent",
      owner,
      agent.clientId,
      async (page, submit) => {
        shown = page;
        return await submit({});
      }
    );
  };
  await signIn();
  assert.equal(shown, null, "an approved app skips the page");
  await assert.rejects(
    act("reconnect-agent", { agentId: agent.agentId }, stranger),
    (error) => error.message === "agent_not_found"
  );
  assert.deepEqual(await act("reconnect-agent", { agentId: agent.agentId }), {
    reconnect: true,
  });
  assert.equal((await invoke()).status, 200, "its tokens keep working");
  const again = await signIn();
  assert.deepEqual(
    shown.machines.find((m) => m.deviceId === shared.id).connected,
    granted,
    "the picker shows what the app already has there"
  );
  assert.deepEqual(
    JSON.parse(
      db
        .prepare("SELECT permissions FROM connections WHERE id=?")
        .get(remote.id).permissions
    ),
    granted,
    "confirming without a change keeps its access"
  );
  assert.equal((await invoke(again.token)).status, 200);
  await signIn();
  assert.equal(shown, null, "one reconnect shows the page once");

  // The machine sees who gave access and from which account.
  const listed = await api("/api/device/connections", {}, shared.token);
  assert.equal(
    listed.connections.find(
      (c) => c.grantId === remote.id || c.id === remote.id
    ).grantedBy,
    `${owner}@example.test`
  );
  assert.equal(listed.account.sharing, true);
  const snapshot = await consoleSnapshot(env, owner);
  assert.deepEqual(snapshot.devices.find((d) => d.id === shared.id).sharing, {
    permissions: limit,
    mcpServers: [notes],
  });
  assert.equal(snapshot.grants.find((g) => g.id === remote.id).remote, true);

  // The dashboard narrows within what the account was allowed, never more.
  await assert.rejects(
    act("permissions", {
      grantId: remote.id,
      permissions: { ...granted, terminal: "full" },
      allow: [],
      block: [],
    }),
    (error) => error.message === "local_approval_required"
  );
  await act("permissions", {
    grantId: remote.id,
    permissions: { ...granted, mcp: false },
    allow: [],
    block: [],
  });
  await act("permissions", {
    grantId: remote.id,
    permissions: granted,
    allow: [],
    block: [],
  });

  // A local grant on the same machine follows only the machine.
  const local = await agents.connect(
    (await agents.account("Local agent", owner)).token
  );
  assert.equal(
    (
      await agents.api("/api/devices/grant", shared.token, {
        code: local.code,
      })
    ).status,
    201
  );
  const stored = (id) =>
    db.prepare("SELECT * FROM connections WHERE id=?").get(id);
  const localBefore = stored(local.connectionId);

  // Lowering the limit narrows remote grants now and moves them to the new
  // revision; raising it later never widens them again.
  const sharing = async (
    revision,
    permissions,
    mcpServers = [],
    folders = null
  ) =>
    await api(
      "/api/device/sharing",
      {
        account: owner,
        revision,
        permissions,
        mcpServers,
        folders: folders ?? { allow: [], block: [] },
      },
      shared.token
    );
  revocations.length = 0;
  const lowered = { ...none, read: "all" };
  assert.equal((await sharing(2, lowered)).status, 200);
  assert.deepEqual(JSON.parse(stored(remote.id).permissions), lowered);
  assert.deepEqual(JSON.parse(stored(remote.id).mcp_servers), []);
  assert.equal(stored(remote.id).trust_revision, 2);
  assert.ok(revocations.includes(remote.id), "Running sessions recheck");
  assert.deepEqual(stored(local.connectionId), localBefore);
  assert.equal((await sharing(2, limit)).error, "sharing_revision_stale");
  assert.equal(
    (
      await api(
        "/api/device/sharing",
        {
          account: stranger,
          revision: 9,
          permissions: limit,
          mcpServers: [],
          folders: { allow: [], block: [] },
        },
        shared.token
      )
    ).error,
    "sharing_account_mismatch"
  );
  assert.equal((await sharing(3, limit, [notes])).status, 200);
  assert.deepEqual(
    JSON.parse(stored(remote.id).permissions),
    lowered,
    "Raising the limit never widens a remote grant"
  );
  await assert.rejects(
    act("permissions", {
      grantId: remote.id,
      permissions: granted,
      allow: [],
      block: [],
    }),
    (error) => error.message === "local_approval_required"
  );
  assert.deepEqual((await invoke()).result.policy.trust, {
    account: owner,
    revision: 3,
  });
  // A grant bound to an older revision carries no authority.
  db.prepare("UPDATE connections SET trust_revision=2 WHERE id=?").run(
    remote.id
  );
  assert.equal((await invoke()).status, 403);
  db.prepare("UPDATE connections SET trust_revision=3 WHERE id=?").run(
    remote.id
  );

  // A block the machine shares with its limit binds remote grants by path:
  // without it the grant stops, and the account may add it, never lift it.
  const vault = await act("folder", {
    deviceId: shared.id,
    name: "Vault",
    path: "~/vault",
  });
  assert.equal(
    (await sharing(5, limit, [notes], { allow: [], block: ["~/vault"] }))
      .status,
    200
  );
  assert.equal((await invoke()).status, 403, "the shared block is missing");
  await act("permissions", {
    grantId: remote.id,
    permissions: lowered,
    allow: [],
    block: [vault.id],
  });
  assert.deepEqual((await invoke()).result.policy.block, ["~/vault"]);
  await assert.rejects(
    act("permissions", {
      grantId: remote.id,
      permissions: lowered,
      allow: [],
      block: [],
    }),
    (error) => error.message === "local_approval_required"
  );

  // Stopping ends every remote grant there; local grants stay.
  assert.equal((await sharing(6, null)).status, 200);
  assert.equal(stored(remote.id).status, "ended");
  assert.equal(stored(local.connectionId).status, "active");
  assert.equal((await invoke()).status, 403);
  assert.equal(
    (await consoleSnapshot(env, owner)).devices.find((d) => d.id === shared.id)
      .sharing,
    null
  );
  db.close();
});
