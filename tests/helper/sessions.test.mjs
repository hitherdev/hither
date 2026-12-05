import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

test("sessions", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-sessions-"));
  process.env.HITHER_STATE_DIR = state;
  const originalCwd = process.cwd();
  const sandboxCwd = await mkdtemp(join(tmpdir(), "hither-session-cwd-"));
  let stopSandbox = async () => {};
  let stopObserving = () => {};
  try {
    process.chdir(sandboxCwd);
    const module = await import("../../src/helper/terminal/sessions.ts");
    const { sessionOperation, revokeSessions } = module;
    const snapshots = [];
    stopObserving = module.onSessionsChanged(() => {
      snapshots.push(module.listLocalSessions());
    });
    ({ stopSandbox } = await import("../../src/helper/terminal/sandbox.ts"));
    const policy = {
      authority: "test",
      permissions: {
        read: "off",
        write: "off",
        terminal: "full",
        browser: false,
        mcp: false,
        desktop: false,
      },
      allow: [],
      block: [],
      expiresAt: Date.now() + 60_000,
      checkedAt: Date.now(),
    };
    const call = async (operation, args, p = policy) =>
      await sessionOperation({
        id: crypto.randomUUID(),
        operation,
        args,
        policy: p,
      });
    const { sessionId } = await call("shell.start", {
      command: "read answer; printf 'answer:%s' \"$answer\"",
    });
    assert.ok(
      snapshots.some((rows) =>
        rows.some((row) => row.id === sessionId && row.running)
      )
    );
    const waiting = call("shell.read", { sessionId, waitMs: 2000 });
    await call("shell.write", { sessionId, input: "hello\n" });
    const output = await waiting;
    assert.equal(output.data, "answer:hello");
    assert.equal(output.cursor, 12);
    assert.equal(output.bytesDropped, 0);
    const page = await call("shell.read", {
      sessionId,
      cursor: 0,
      maxBytes: 4,
    });
    assert.equal(page.data, "answ");
    assert.equal(page.cursor, 4);
    assert.equal(page.more, true);
    assert.equal(
      (
        await call("shell.read", {
          sessionId,
          cursor: page.cursor,
          maxBytes: 4,
        })
      ).data,
      "er:h"
    );
    await assert.rejects(
      call("shell.status", { sessionId }, { ...policy, authority: "other" }),
      /session_not_found/
    );
    const startId = `${crypto.randomUUID()}.${crypto.randomUUID()}`;
    const named = await sessionOperation({
      id: startId,
      operation: "shell.start",
      args: { command: "sleep 60" },
      policy,
    });
    assert.equal(
      named.sessionId,
      startId,
      "a session is named by the call that started it"
    );
    const killed = await call("shell.kill", { sessionId: startId });
    assert.deepEqual(
      [killed.status, killed.signal === null, killed.exitCode > 128],
      ["killed", false, true],
      "kill reports killed with the signal and its exit code"
    );
    assert.ok(
      snapshots.some((rows) =>
        rows.some((row) => row.id === startId && !row.running)
      )
    );
    const running = await call("shell.start", { command: "sleep 60" });
    revokeSessions("test");
    await call("shell.read", { sessionId: running.sessionId, waitMs: 2000 });
    assert.equal(
      (await call("shell.status", { sessionId: running.sessionId })).status,
      "killed",
      "a revoked session reports killed"
    );
    await assert.rejects(
      call("shell.start", { command: "printf must-not-run" }),
      /connection_policy_changed/
    );
    const expired = await call(
      "shell.start",
      { command: "sleep 60" },
      { ...policy, checkedAt: Date.now() + 1, expiresAt: Date.now() + 10 }
    );
    const deadline = Date.now() + 2000;
    while (
      (await call("shell.status", { sessionId: expired.sessionId })).status ===
      "running"
    ) {
      if (Date.now() > deadline) {
        throw new Error("session did not expire");
      }
      await call("shell.read", { sessionId: expired.sessionId, waitMs: 20 });
    }
    module.extendSessions("test");
    assert.equal(
      (await call("shell.status", { sessionId: expired.sessionId })).status,
      "killed",
      "Extension never revives an ended session"
    );
    const extended = await call(
      "shell.start",
      { command: "read answer; printf '%s' \"$answer\"" },
      { ...policy, authority: "extended", expiresAt: Date.now() + 60_000 }
    );
    module.extendSessions("extended");
    module.reconcileSessions([{ authority: "extended", expiresAt: null }]);
    const extendedOutput = await call(
      "shell.write",
      { sessionId: extended.sessionId, input: "continued\n" },
      { ...policy, authority: "extended" }
    );
    assert.equal(
      extendedOutput.stdout,
      "continued",
      "Live sessions continue after lifetime reconciliation"
    );
    for (let i = 0; i < 8; i++) {
      await call(
        "shell.start",
        { command: "printf capped" },
        { ...policy, authority: "cap" }
      );
    }
    await assert.rejects(
      call(
        "shell.start",
        { command: "printf overflow" },
        { ...policy, authority: "cap" }
      ),
      /session_limit/
    );
    revokeSessions("cap");
    const race = call(
      "shell.start",
      { command: "sleep 60" },
      { ...policy, authority: "race" }
    );
    revokeSessions("race");
    await assert.rejects(race, /connection_revoked/);
    const temporaryPolicy = {
      ...policy,
      authority: "temporary",
      temporary: true,
      permissions: { ...policy.permissions, terminal: "sandboxed" },
      expiresAt: Date.now() + 2000,
    };
    const temporary = await call(
      "shell.start",
      { command: "sleep 60" },
      temporaryPolicy
    );
    const temporaryDeadline = Date.now() + 4000;
    while (
      (
        await call(
          "shell.read",
          { sessionId: temporary.sessionId, waitMs: 100 },
          temporaryPolicy
        )
      ).status === "running"
    ) {
      if (Date.now() > temporaryDeadline) {
        throw new Error("temporary session survived connection expiry");
      }
    }
    const defaultIdle = await call(
      "shell.start",
      { command: "sleep 60" },
      { ...policy, authority: "default-idle", expiresAt: null }
    );
    const clock = Date.now;
    try {
      const later = clock() + 16 * 60_000;
      Date.now = () => later;
      assert.equal(
        (
          await call(
            "shell.status",
            { sessionId: defaultIdle.sessionId },
            { ...policy, authority: "default-idle" }
          )
        ).status,
        "running"
      );
    } finally {
      Date.now = clock;
      revokeSessions("default-idle");
    }
    // Finished sessions stay readable but must not block new ones.
    const short = { ...policy, authority: "short" };
    for (let run = 0; run < 12; run++) {
      const done = await call("shell.start", { command: "true" }, short);
      let state;
      do {
        state = await call(
          "shell.read",
          { sessionId: done.sessionId, waitMs: 2000 },
          short
        );
      } while (state.status === "running");
      assert.deepEqual(
        [state.status, state.exitCode, state.signal],
        ["completed", 0, null],
        "a session that exits reports completed with its exit code"
      );
    }
    assert.ok(
      (await call("shell.list", {}, short)).sessions.length <= 32,
      "finished sessions are bounded"
    );
    const idle = await call(
      "shell.start",
      { command: "sleep 60" },
      { ...policy, authority: "idle", expiresAt: null }
    );
    const realNow = Date.now;
    try {
      const later = realNow() + 16 * 60_000;
      Date.now = () => later;
      await call(
        "shell.status",
        { sessionId: idle.sessionId },
        { ...policy, authority: "idle" }
      );
    } finally {
      Date.now = realNow;
    }
    const idleState = await call(
      "shell.read",
      { sessionId: idle.sessionId, waitMs: 2000 },
      { ...policy, authority: "idle" }
    );
    assert.equal(
      idleState.status,
      "running",
      "idle time never kills a running process"
    );
    revokeSessions("idle");

    // Quiet processes survive maintenance regardless of session listing.
    const listed = { ...policy, authority: "listed", expiresAt: null };
    const quiet = await call("shell.start", { command: "sleep 60" }, listed);
    const listClock = Date.now;
    const startedAt = listClock();
    try {
      Date.now = () => startedAt + 40_000;
      await call("shell.list", {}, listed);
      Date.now = () => startedAt + 70_000;
      await call("shell.list", {}, listed);
    } finally {
      Date.now = listClock;
    }
    const quietState = await call(
      "shell.read",
      { sessionId: quiet.sessionId, waitMs: 2000 },
      listed
    );
    assert.equal(
      quietState.status,
      "running",
      "quiet running processes survive maintenance"
    );
    revokeSessions("listed");

    // Background jobs end with their session's shell.
    if (process.platform !== "win32") {
      const background = await call("shell.start", {
        command: "sleep 120 </dev/null >/dev/null 2>&1 & echo $!",
      });
      let output = "";
      let shell = { cursor: 0, status: "running" };
      while (shell.status === "running") {
        shell = await call("shell.read", {
          sessionId: background.sessionId,
          cursor: shell.cursor,
          waitMs: 2000,
        });
        output += shell.data;
      }
      const pid = Number(output.trim());
      assert.ok(pid > 0, shell.data);
      const gone = Date.now() + 2000;
      let alive = true;
      // oxlint-disable-next-line hither/no-polling-loop-in-tests -- No OS event notifies exit of an unrelated grandchild PID.
      while (alive && Date.now() < gone) {
        try {
          process.kill(pid, 0);
          // oxlint-disable-next-line hither/no-real-time-wait-in-tests -- Wait briefly between OS kill(pid, 0) liveness probes.
          await new Promise((resolve) => setTimeout(resolve, 20));
        } catch {
          alive = false;
        }
      }
      if (alive) {
        process.kill(pid, "SIGKILL");
      }
      assert.equal(alive, false, "background job outlived its session");
    }
  } finally {
    stopObserving();
    await stopSandbox();
    process.chdir(originalCwd);
    await rm(sandboxCwd, { recursive: true, force: true });
    await rm(state, { recursive: true, force: true });
  }
  console.log("session lifecycle passed");
});
