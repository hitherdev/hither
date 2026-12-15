import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("setup local mcp", async () => {
  // Local MCP servers run outside the Terminal sandbox, so only the separate
  // question on the computer may grant them. The setup key can only remove them.
  const fixture = await workerFixture();
  fixture.env.DEVICES = {
    getByName: () => ({ revokeSessions: async () => {} }),
  };
  const agents = agentFixture(fixture);
  const stored = (connectionId) => {
    const row = fixture.db
      .prepare(
        "SELECT requested_permissions, permissions FROM connections WHERE id=?"
      )
      .get(connectionId);
    return {
      requested: JSON.parse(row.requested_permissions),
      permissions: JSON.parse(row.permissions),
    };
  };
  const files = {
    read: "all",
    write: "off",
    terminal: "off",
    browser: false,
    mcp: false,
    desktop: false,
  };
  let computers = 0;
  const register = async (code, answers) =>
    await agents.api("/api/devices/register", null, {
      code,
      name: `Computer ${++computers}`,
      deviceToken: crypto.randomUUID().repeat(2),
      ...answers,
    });
  try {
    const account = await agents.account();
    const standard = await agents.connect(account.token);
    assert.equal(
      stored(standard.connectionId).requested.mcp,
      false,
      "A connect request without permissions does not ask for MCP servers"
    );
    assert.equal(
      stored(standard.connectionId).requested.desktop,
      false,
      "A connect request without permissions does not ask for Desktop"
    );

    const temporary = await agents.connect(account.token, {
      permissions: ["read", "mcp"],
      temporary: true,
    });
    assert.equal(
      stored(temporary.connectionId).requested.mcp,
      false,
      "A temporary request drops MCP servers"
    );
    const guest = await agents.connect(agents.anonymous().token, {
      permissions: ["read", "mcp"],
    });
    assert.equal(
      stored(guest.connectionId).requested.mcp,
      false,
      "An anonymous request drops MCP servers"
    );
    assert.equal((await register(guest.code, { mcp: true })).status, 201);
    assert.equal(
      stored(guest.connectionId).permissions.mcp,
      false,
      "A local Yes cannot add MCP servers to temporary access"
    );

    const unasked = await agents.connect(account.token, {
      permissions: ["read"],
    });
    const ticked = await agents.api("/api/connect/permissions", unasked.human, {
      ...files,
      mcp: true,
    });
    assert.equal(ticked.status, 400, "The setup key cannot tick MCP servers");
    assert.equal(ticked.body.error, "mcp_requires_local_approval");
    assert.equal((await register(unasked.code, { mcp: true })).status, 201);
    assert.equal(
      stored(unasked.connectionId).permissions.mcp,
      false,
      "A local Yes cannot add MCP servers the agent did not request"
    );

    const lasting = await agents.connect(account.token, {
      permissions: ["read", "mcp"],
    });
    assert.equal(
      stored(lasting.connectionId).requested.mcp,
      true,
      "A lasting request keeps MCP servers for the local question"
    );
    const kept = await agents.api("/api/connect/permissions", lasting.human, {
      ...files,
      mcp: true,
    });
    assert.equal(
      kept.status,
      200,
      "The setup page can resend MCP servers the agent still asks for"
    );
    const unticked = await agents.api(
      "/api/connect/permissions",
      lasting.human,
      {
        ...files,
      }
    );
    assert.equal(unticked.status, 200, "The setup key can untick MCP servers");
    const restored = await agents.api(
      "/api/connect/permissions",
      lasting.human,
      {
        ...files,
        mcp: true,
      }
    );
    assert.equal(
      restored.status,
      400,
      "The setup key cannot restore MCP servers after unticking"
    );
    assert.equal(restored.body.error, "mcp_requires_local_approval");
    const inspected = await agents.api("/api/pairings/inspect", null, {
      code: lasting.code,
    });
    assert.equal(
      inspected.body.permissions.mcp,
      false,
      "Unticked MCP servers reach the helper as unrequested, so it asks nothing"
    );
    assert.equal((await register(lasting.code, { mcp: true })).status, 201);
    assert.equal(
      stored(lasting.connectionId).permissions.mcp,
      false,
      "A local Yes cannot restore MCP servers the person unticked"
    );

    const desktopRequest = await agents.connect(account.token, {
      permissions: ["desktop"],
    });
    const desktopToken = crypto.randomUUID().repeat(2);
    const desktopMachine = await agents.api("/api/devices/register", null, {
      code: desktopRequest.code,
      name: "Desktop only",
      deviceToken: desktopToken,
      desktop: true,
    });
    assert.equal(desktopMachine.status, 201);
    const reconciled = await agents.api(
      "/api/device/session-policies",
      desktopToken,
      {
        authorities: [desktopRequest.connectionId],
      }
    );
    assert.equal(reconciled.body.policies.length, 1);
    assert.equal(reconciled.body.policies[0].permissions.desktop, true);
    assert.equal(reconciled.body.policies[0].permissions.terminal, "off");

    for (const answer of [undefined, false, true]) {
      const agent = await agents.account();
      const request = await agents.connect(agent.token, {
        permissions: ["read", "terminal", "desktop", "mcp"],
      });
      const pending = await agents.api("/api/pairings/inspect", null, {
        code: request.code,
      });
      assert.equal(
        pending.body.permissions.mcp,
        true,
        "Inspection shows requested MCP servers so the helper asks"
      );
      const approved = await register(
        request.code,
        answer === undefined
          ? { desktop: true }
          : { desktop: true, mcp: answer }
      );
      assert.equal(approved.status, 201, "Any MCP answer approves the request");
      const { permissions } = stored(request.connectionId);
      assert.equal(
        permissions.mcp,
        answer === true,
        "MCP servers need a local Yes; No and omission keep them off"
      );
      assert.equal(
        permissions.desktop,
        true,
        "The MCP answer leaves the Desktop answer alone"
      );
      assert.equal(
        permissions.terminal,
        "sandboxed",
        "Allowing MCP servers never unsandboxes Terminal"
      );
    }

    const device = await agents.account();
    const first = await agents.connect(device.token, { permissions: ["read"] });
    const deviceToken = "m".repeat(64);
    assert.equal(
      (
        await agents.api("/api/devices/register", null, {
          code: first.code,
          name: "Shared",
          deviceToken,
        })
      ).status,
      201
    );
    const second = await agents.connect((await agents.account()).token, {
      permissions: ["read", "mcp"],
    });
    const granted = await agents.api("/api/devices/grant", deviceToken, {
      code: second.code,
      mcp: true,
    });
    assert.equal(granted.status, 201);
    assert.equal(
      stored(second.connectionId).permissions.mcp,
      true,
      "A local Yes grants MCP servers on an already registered computer"
    );
    console.log(
      "PASS: connect asks for MCP servers only when requested on lasting access; the setup key can only untick them; only a local Yes grants them on register and grant"
    );
  } finally {
    fixture.db.close();
  }
});

test("session refresh reads all live permissions in one query after authentication", async () => {
  const fixture = await workerFixture();
  const { db, env } = fixture;
  try {
    const agents = agentFixture(fixture);
    const account = await agents.account();
    const request = await agents.connect(account.token);
    const token = crypto.randomUUID().repeat(2);
    const { body: machine } = await agents.api("/api/devices/register", null, {
      code: request.code,
      name: "Shared",
      deviceToken: token,
    });
    const permissions = {
      read: "all",
      write: "all",
      terminal: "full",
      browser: true,
      desktop: true,
      mcp: true,
    };
    const restricted = { ...permissions, write: "off", browser: false };
    db.prepare(
      "INSERT INTO device_accounts(device_id,account_id,permissions) VALUES(?,?,?)"
    ).run(machine.deviceId, account.accountId, JSON.stringify(restricted));
    const insert = db.prepare(
      "INSERT INTO connections(id,agent_id,device_id,status,approved_at,access_expires_at,requested_permissions,permissions,approved_permissions) VALUES(?,?,?,'active',0,?,?,?,?)"
    );
    const expires = Date.now() + 60_000;
    const authorities = Array.from({ length: 64 }, (_, index) => {
      const id = crypto.randomUUID();
      const agent = crypto.randomUUID();
      db.prepare(
        "INSERT INTO agents(id,kind,name) VALUES(?,'anonymous_oauth','test')"
      ).run(agent);
      insert.run(
        id,
        agent,
        machine.deviceId,
        index === 0 ? expires : null,
        JSON.stringify(permissions),
        JSON.stringify(permissions),
        JSON.stringify(permissions)
      );
      return id;
    });
    const prepare = env.DB.prepare;
    let queries = 0;
    env.DB.prepare = (sql) => {
      queries++;
      return prepare(sql);
    };
    const refresh = async (ids) =>
      await agents.api("/api/device/session-policies", token, {
        authorities: ids,
      });
    const result = await refresh(authorities);
    assert.equal(result.status, 200);
    const byId = new Map(result.body.policies.map((p) => [p.authority, p]));
    assert.equal(byId.size, 64);
    assert.deepEqual(byId.get(authorities[1]).permissions, restricted);
    assert.deepEqual(byId.get(authorities[0]), {
      authority: authorities[0],
      expiresAt: expires,
      permissions: {
        ...restricted,
        terminal: "sandboxed",
        mcp: false,
        desktop: false,
      },
    });
    assert.equal(queries, 2);

    // A grant past what the machine approved is left out without costing the
    // others their access: no approval, a lifted block, or an old sharing
    // revision. A narrower approval narrows the answer.
    const [, unapproved, unblocked, stale, narrowed, shared] = authorities;
    const set = (column, value, id) =>
      db
        .prepare(`UPDATE connections SET ${column}=? WHERE id=?`)
        .run(value, id);
    set("approved_permissions", null, unapproved);
    set(
      "approved_folders",
      JSON.stringify({ allow: [], block: ["/private"] }),
      unblocked
    );
    set(
      "approved_permissions",
      JSON.stringify({ ...permissions, terminal: "off" }),
      narrowed
    );
    db.prepare(
      "UPDATE device_accounts SET trust_revision=2, shareable_permissions=? WHERE device_id=?"
    ).run(JSON.stringify({ ...permissions, desktop: false }), machine.deviceId);
    set("trust_revision", 1, stale);
    set("trust_revision", 2, shared);
    queries = 0;
    const bounded = new Map(
      (await refresh(authorities)).body.policies.map((p) => [p.authority, p])
    );
    assert.equal(queries, 2);
    assert.equal(bounded.size, 61);
    for (const id of [unapproved, unblocked, stale]) {
      assert.equal(bounded.has(id), false);
    }
    assert.equal(bounded.get(narrowed).permissions.terminal, "off");
    assert.deepEqual(bounded.get(shared).permissions, {
      ...restricted,
      desktop: false,
    });
    db.prepare("UPDATE connections SET access_expires_at=1 WHERE id=?").run(
      authorities[0]
    );
    assert.deepEqual(
      (await refresh([authorities[0], crypto.randomUUID()])).body.policies,
      []
    );
    assert.equal(
      (await refresh([...authorities, request.connectionId])).status,
      400
    );
  } finally {
    db.close();
  }
});
