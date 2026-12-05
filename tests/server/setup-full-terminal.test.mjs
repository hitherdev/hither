import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { agentFixture } from "../support/agent-fixture.mjs";
import { workerFixture } from "../support/worker-fixture.mjs";

test("setup full terminal", async () => {
  const fixture = await workerFixture();
  fixture.env.DEVICES = {
    getByName: () => ({ revokeSessions: async () => {} }),
  };
  const agents = agentFixture(fixture);
  try {
    const account = await agents.account();
    const terminal = {
      read: "off",
      write: "off",
      terminal: "sandboxed",
      browser: false,
      mcp: false,
      desktop: false,
    };
    const pending = await agents.connect(account.token, {
      permissions: ["terminal", "desktop"],
    });
    const saved = await agents.api("/api/connect/permissions", pending.human, {
      ...terminal,
      terminal: "full",
    });
    assert.equal(saved.status, 400, "Setup keys cannot choose full Terminal");
    assert.equal(saved.body.error, "full_terminal_requires_local_approval");
    const unasked = await agents.connect(account.token, {
      permissions: ["read"],
    });
    const desktopDenied = await agents.api(
      "/api/connect/permissions",
      unasked.human,
      { ...terminal, desktop: true }
    );
    assert.equal(desktopDenied.status, 400, "Setup keys cannot tick desktop");
    const inspected = await agents.api("/api/pairings/inspect", null, {
      code: pending.code,
    });
    assert.equal(
      inspected.body.permissions.terminal,
      "sandboxed",
      "A refused update leaves Terminal sandboxed"
    );
    const approved = await agents.api("/api/devices/register", null, {
      code: pending.code,
      name: "Laptop",
      deviceToken: "x".repeat(64),
      fullTerminal: true,
      desktop: true,
    });
    assert.equal(approved.status, 201);
    assert.equal(
      JSON.parse(
        fixture.db
          .prepare("SELECT permissions FROM connections WHERE id=?")
          .get(pending.connectionId).permissions
      ).terminal,
      "full",
      "Explicit local consent grants full Terminal"
    );
    assert.equal(
      JSON.parse(
        fixture.db
          .prepare("SELECT permissions FROM connections WHERE id=?")
          .get(pending.connectionId).permissions
      ).desktop,
      true,
      "Local Yes grants desktop on a lasting connection"
    );
    const selectable = await agents.connect(account.token, {
      permissions: ["read", "desktop"],
    });
    const selected = await agents.api("/api/pairings/inspect", null, {
      code: selectable.code,
    });
    assert.equal(
      selected.body.permissions.desktop,
      true,
      "Inspection retains the pending desktop request for the local question"
    );
    const unticked = await agents.api(
      "/api/connect/permissions",
      selectable.human,
      { ...terminal, desktop: false }
    );
    assert.equal(unticked.status, 200, "Setup key can untick desktop");
    const restored = await agents.api(
      "/api/connect/permissions",
      selectable.human,
      { ...terminal, desktop: true }
    );
    assert.equal(
      restored.status,
      400,
      "Setup key cannot restore desktop after unticking"
    );
    const afterUntick = await agents.api("/api/pairings/inspect", null, {
      code: selectable.code,
    });
    assert.equal(
      afterUntick.body.permissions.desktop,
      false,
      "Unticked desktop reaches the helper as unrequested"
    );
    const unaskedYes = await agents.api("/api/devices/register", null, {
      code: unasked.code,
      name: "Unasked",
      deviceToken: crypto.randomUUID().repeat(2),
      desktop: true,
    });
    assert.equal(unaskedYes.status, 201);
    assert.equal(
      JSON.parse(
        fixture.db
          .prepare("SELECT permissions FROM connections WHERE id=?")
          .get(unasked.connectionId).permissions
      ).desktop,
      false,
      "Local Yes cannot add unrequested desktop"
    );
    const narrowed = await agents.api(
      "/api/connect/permissions",
      pending.human,
      terminal
    );
    assert.equal(narrowed.status, 200);
    assert.equal(
      narrowed.body.permissions.terminal,
      "sandboxed",
      "A setup key can narrow locally approved full Terminal"
    );
    for (const temporary of [false, true]) {
      for (const platform of ["linux", "win32"]) {
        const matrixAgent = await agents.account();
        for (const fullTerminal of [false, true, undefined]) {
          const connection = await agents.connect(matrixAgent.token, {
            permissions: ["read", "terminal", "desktop"],
            temporary,
          });
          const inspected = await agents.api("/api/pairings/inspect", null, {
            code: connection.code,
            platform,
          });
          assert.equal(
            inspected.body.permissions.terminal,
            temporary && platform === "win32" ? "off" : "sandboxed",
            "Inspection applies the Windows temporary restriction"
          );
          const result = await agents.api("/api/devices/register", null, {
            code: connection.code,
            name: "Computer",
            deviceToken: crypto.randomUUID().repeat(2),
            platform,
            ...(fullTerminal === undefined ? {} : { desktop: fullTerminal }),
            ...(fullTerminal === undefined ? {} : { fullTerminal }),
          });
          assert.equal(
            result.status,
            201,
            "Local Terminal decisions still approve the connection"
          );
          const permissions = JSON.parse(
            fixture.db
              .prepare("SELECT permissions FROM connections WHERE id=?")
              .get(connection.connectionId).permissions
          );
          assert.equal(
            JSON.parse(
              fixture.db
                .prepare("SELECT permissions FROM connections WHERE id=?")
                .get(connection.connectionId).permissions
            ).desktop,
            !temporary && fullTerminal === true,
            "Desktop needs local Yes and lasting access; No and omission keep it off"
          );
          let expected = "sandboxed";
          if (platform === "win32") {
            expected = !temporary && fullTerminal === true ? "full" : "off";
          } else if (!temporary && fullTerminal === true) {
            expected = "full";
          }
          assert.equal(
            permissions.terminal,
            expected,
            "Full requires explicit lasting consent; Windows has no sandbox"
          );
          assert.equal(
            permissions.read,
            "all",
            "Declining Terminal preserves file access"
          );
          assert.equal(
            permissions.mcp,
            false,
            "Local Terminal consent never enables MCP servers"
          );
        }
      }
    }
    const withoutTerminal = await agents.connect(account.token, {
      permissions: ["read"],
    });
    assert.equal(
      (
        await agents.api("/api/devices/register", null, {
          code: withoutTerminal.code,
          name: "No Terminal",
          deviceToken: "z".repeat(64),
          fullTerminal: true,
        })
      ).status,
      201
    );
    assert.equal(
      JSON.parse(
        fixture.db
          .prepare("SELECT permissions FROM connections WHERE id=?")
          .get(withoutTerminal.connectionId).permissions
      ).terminal,
      "off",
      "Local consent cannot add unrequested Terminal"
    );
    console.log(
      "PASS: setup keys cannot choose full Terminal; temporary and Windows approval limits, default No, and requested permission ceilings hold"
    );
  } finally {
    fixture.db.close();
  }
});
