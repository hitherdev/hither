import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vite-plus/test";

import {
  BundledMcp,
  sanitizeStderr,
} from "../../src/helper/plugins/bundled-mcp.ts";
import { browserPackage } from "../../src/shared/browser-backend.ts";
import { desktopPackage } from "../../src/shared/desktop-backend.ts";

// Every helper module in this file reads state from a fresh temporary directory.
const isolatedState = join(
  await mkdtemp(join(tmpdir(), "bundled-mcp-state-")),
  "state"
);
process.env.HITHER_STATE_DIR = isolatedState;

test("each release ships the tool versions the shortcuts translate for", async () => {
  const { dependencies } = JSON.parse(
    await readFile("packages/helper-tools/package.json", "utf-8")
  );
  assert.equal(dependencies[browserPackage.name], browserPackage.version);
  assert.equal(dependencies[desktopPackage.name], desktopPackage.version);
});

test("bundled MCP lifecycle and sanitized stderr", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bundled-mcp-"));

  let child;
  try {
    // 1. BundledMcp lifecycle + stderr ring buffer tests
    const source = `process.stderr.write('startup banner\\n'); require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const m=JSON.parse(line); if(!m.id) return;
      if(m.params?.name==='hang') return;
      if(m.params?.name==='crash') process.exit(1);
      const result=m.method==='tools/list'?{tools:[{name:'example',description:'First sentence. More detail.',inputSchema:{type:'object',required:['value'],properties:{value:{type:'string'}}}}]}:{echo:m.params};
      console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
    });`;
    let stops = 0;
    let stopped;
    const lifecycleStderr = [];
    const plugin = new BundledMcp(
      async () => ({
        executable: process.execPath,
        args: ["-e", source],
        stopped: async () => {
          stops++;
          stopped?.();
        },
      }),
      "fixture",
      (command, args, options) => {
        child = spawn(command, args, {
          ...options,
          env: {
            ...process.env,
            HITHER_STATE_DIR: isolatedState,
          },
        });
        return child;
      },
      1000,
      100,
      (tail) => lifecycleStderr.push(tail)
    );
    const [a, b] = await Promise.all([
      plugin.call("a", {}),
      plugin.call("b", {}),
    ]);
    assert.equal(a.echo.name, "a", "Concurrent responses match their request");
    assert.equal(b.echo.name, "b", "Concurrent responses stay isolated");
    assert.deepEqual(
      (await plugin.call("tools/list", {})).tools[0],
      { name: "example", description: "First sentence.", required: ["value"] },
      "List returns compact tools"
    );
    assert.equal(
      (await plugin.call("tools/describe", { name: "example" })).inputSchema
        .properties.value.type,
      "string",
      "Describe returns the full schema"
    );
    await assert.rejects(
      plugin.call("hang", {}),
      /^Error: fixture_timeout$/,
      "A nonresponding tool times out with a clean error code"
    );
    await assert.rejects(
      plugin.call("crash", {}),
      /^Error: fixture_disconnected$/,
      "A crash rejects pending requests with a clean error code"
    );
    assert.equal(stops, 1, "A crashed server runs its stop hook once");
    const idleStop = new Promise((resolve) => {
      stopped = resolve;
    });
    await plugin.call("restart", {});
    await once(child, "exit");
    await idleStop;
    assert.notEqual(
      child.signalCode,
      null,
      "The supervisor stops an idle subprocess"
    );
    assert.equal(stops, 2, "An idle stop runs the stop hook once");
    await plugin.call("again", {});
    await plugin.stop();
    assert.equal(stops, 3, "An explicit stop runs the stop hook once");
    assert.deepEqual(
      lifecycleStderr,
      ["startup banner"],
      "Only the timed-out process reports stderr; idle and explicit stops stay quiet"
    );

    // 2. Pre-initialize crash captures sanitized stderr without polluting error.message
    const captured = [];
    const earlyExit = new BundledMcp(
      async () => ({
        executable: process.execPath,
        args: [
          "-e",
          `process.stderr.write("\\x1b[31mboom\\x1b[0m https://example.com/cb?token=secret&x=1\\n"); process.exit(2);`,
        ],
      }),
      "early",
      spawn,
      1000,
      100,
      (tail) => captured.push(tail)
    );
    await assert.rejects(
      earlyExit.call("ping", {}),
      /^Error: early_disconnected$/,
      "Pre-init exit keeps error code clean"
    );
    assert.equal(captured.length, 1, "Stderr tail is reported once on failure");
    assert.equal(
      captured[0],
      "boom https://example.com/cb?[redacted]",
      "Stderr strips ANSI codes and redacts URL query strings"
    );
    assert.ok(
      Buffer.byteLength(sanitizeStderr("x".repeat(5000), 1024)) <= 1024,
      "Stderr tail is bounded"
    );
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("Desktop access can't manage the desktop server's own sandboxes", async () => {
  const { callDesktop } = await import("../../src/helper/plugins/desktop.ts");
  for (const name of ["desktop_sandbox_install", "desktop_sandbox_exec"]) {
    await assert.rejects(
      callDesktop({ name, arguments: {} }),
      /desktop_sandbox_not_allowed/
    );
  }
});

test("Desktop revocation during the grant check prevents starting a server", async () => {
  const { DesktopGrants } =
    await import("../../src/helper/plugins/desktop-grants.ts");
  const { callDesktop, releaseDesktop, desktopUsers } =
    await import("../../src/helper/plugins/desktop.ts");
  const dispatch = vi.spyOn(BundledMcp.prototype, "call").mockResolvedValue({});
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    for (const deviceWide of [false, true]) {
      let entered;
      const checking = new Promise((resolve) => {
        entered = resolve;
      });
      let finish;
      const grant = new Promise((resolve) => {
        finish = resolve;
      });
      const check = vi
        .spyOn(DesktopGrants.prototype, "check")
        .mockImplementation(async () => {
          entered();
          await grant;
        });
      try {
        const authority = crypto.randomUUID();
        const before = Date.now();
        const call = callDesktop(
          { name: "desktop_snapshot" },
          { authority, checkedAt: before }
        );
        await checking;
        await releaseDesktop(deviceWide ? undefined : authority, before);
        finish();
        await assert.rejects(call, /connection_policy_changed/);
        assert.deepEqual(desktopUsers(), []);
      } finally {
        finish();
        check.mockRestore();
      }
    }
  } finally {
    dispatch.mockRestore();
    Object.defineProperty(process, "platform", platform);
  }
});

/** A fixture server that answers every request and records each method it receives. */
function recordingLaunch(frames) {
  const source = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id)console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}}))})`;
  return {
    command: async () => ({
      executable: process.execPath,
      args: ["-e", source],
    }),
    launch: (command, args, options) => {
      const child = spawn(command, args, options);
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (chunk, ...rest) => {
        frames.push(JSON.parse(chunk).method);
        return write(chunk, ...rest);
      };
      return child;
    },
  };
}

test("Stop during startup sends no request once the server is ready", async () => {
  const frames = [];
  const { command, launch } = recordingLaunch(frames);
  let resume;
  const gate = new Promise((resolve) => {
    resume = resolve;
  });
  const plugin = new BundledMcp(
    async () => {
      await gate;
      return await command();
    },
    "fixture",
    launch,
    2000,
    500
  );
  const call = plugin.call("act", {});
  const stopping = plugin.stop();
  resume();
  await assert.rejects(call, /^Error: fixture_stopped$/);
  await stopping;
  assert.ok(!frames.includes("tools/call"), `frames: ${frames.join(",")}`);
  // A later call starts a fresh server.
  assert.deepEqual(await plugin.call("again", {}), {});
  assert.ok(frames.includes("tools/call"));
  await plugin.stop();
});

test("a dispatch guard runs immediately before the request is written", async () => {
  const frames = [];
  const { command, launch } = recordingLaunch(frames);
  let resume;
  const gate = new Promise((resolve) => {
    resume = resolve;
  });
  const plugin = new BundledMcp(
    async () => {
      await gate;
      return await command();
    },
    "fixture",
    launch,
    2000,
    500
  );
  let allowed = true;
  const call = plugin.call("act", {}, () => {
    if (!allowed) {
      throw new Error("guard_refused");
    }
  });
  allowed = false;
  resume();
  await assert.rejects(call, /^Error: guard_refused$/);
  assert.ok(!frames.includes("tools/call"), `frames: ${frames.join(",")}`);
  await plugin.stop();
});

test("Desktop Stop and revocation during startup prevent a late dispatch", async () => {
  const { stateDir } = await import("../../src/helper/state.ts");
  assert.ok(
    stateDir.startsWith(tmpdir()),
    "state stays in a temporary directory"
  );
  const control = await import("../../src/helper/plugins/desktop-control.ts");
  const { callDesktop, releaseDesktop } =
    await import("../../src/helper/plugins/desktop.ts");
  const { DesktopGrants } =
    await import("../../src/helper/plugins/desktop-grants.ts");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "darwin" });
  const grants = vi
    .spyOn(DesktopGrants.prototype, "check")
    .mockResolvedValue(undefined);
  control.setIndicator(async () => true);
  // The fake server waits for startup, then dispatches only if the guard allows.
  let startup;
  const sent = [];
  let entered = 0;
  let arrivals = [];
  // Resolves once `count` calls are waiting on the fake server's startup.
  const waiting = async (count) =>
    await new Promise((resolve) => {
      arrivals.push([count, resolve]);
      if (entered >= count) {
        resolve();
      }
    });
  const dispatch = vi
    .spyOn(BundledMcp.prototype, "call")
    .mockImplementation(async (name, _args, admit) => {
      entered++;
      arrivals = arrivals.filter(([count, resolve]) => {
        if (entered >= count) {
          resolve();
        }
        return entered < count;
      });
      await startup;
      admit?.();
      sent.push(name);
      return {};
    });
  try {
    // Revoking one connection while another keeps the server alive.
    let started;
    startup = new Promise((resolve) => {
      started = resolve;
    });
    const keeper = crypto.randomUUID();
    const revoked = crypto.randomUUID();
    const keeping = callDesktop(
      { name: "tools/list" },
      { authority: keeper, checkedAt: Date.now() }
    );
    const late = callDesktop(
      { name: "desktop_click" },
      { authority: revoked, checkedAt: Date.now() }
    );
    await waiting(2);
    await releaseDesktop(revoked, Date.now() + 1);
    started();
    await keeping;
    await assert.rejects(late, /connection_policy_changed|desktop_stopped/);
    assert.deepEqual(sent, ["tools/list"], "the revoked call never dispatched");

    // Stop works in memory even when the pause file cannot be written.
    sent.length = 0;
    await rm(stateDir, { recursive: true, force: true });
    await writeFile(stateDir, "not a directory");
    startup = new Promise((resolve) => {
      started = resolve;
    });
    const agent = crypto.randomUUID();
    const stopped = callDesktop(
      { name: "desktop_click" },
      { authority: agent, checkedAt: Date.now() }
    );
    await waiting(3);
    assert.equal(control.desktopController()?.authority, agent);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await control.stopDesktop();
    error.mockRestore();
    started();
    await assert.rejects(stopped, /desktop_stopped|desktop_paused/);
    assert.deepEqual(sent, [], "a stopped call never dispatched");
    assert.equal(control.desktopPaused(), true);
    assert.equal(control.desktopController(), null);
    await assert.rejects(
      callDesktop(
        { name: "desktop_click" },
        { authority: agent, checkedAt: Date.now() }
      ),
      /desktop_paused/
    );
    control.resumeDesktop();
    assert.equal(control.desktopPaused(), false);
  } finally {
    dispatch.mockRestore();
    grants.mockRestore();
    Object.defineProperty(process, "platform", platform);
    await rm(stateDir, { recursive: true, force: true });
  }
});
