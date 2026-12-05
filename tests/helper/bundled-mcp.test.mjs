import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { test, vi } from "vite-plus/test";

import {
  BundledMcp,
  sanitizeStderr,
} from "../../src/helper/plugins/bundled-mcp.ts";
import {
  cachedBundledTool,
  ensureBundledTool,
  runtimeNode,
  toolDirectory,
} from "../../src/helper/plugins/command.ts";

const execute = promisify(execFile);

test("bundled MCP lifecycle, sanitized stderr, and atomic tool cache", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bundled-mcp-"));
  process.env.HITHER_STATE_DIR = join(directory, "state");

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
            HITHER_STATE_DIR: process.env.HITHER_STATE_DIR,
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

    // 3. Offline npm-pack tarball fixture tests for ensureBundledTool / cachedBundledTool
    const fixturePkgDir = join(directory, "fixture-pkg");
    await mkdir(join(fixturePkgDir, "bin"), { recursive: true });
    await writeFile(
      join(fixturePkgDir, "package.json"),
      JSON.stringify({
        name: "hither-fixture-tool",
        version: "1.0.0",
        bin: { "hither-fixture-tool": "./bin/cli.js" },
      })
    );
    await writeFile(
      join(fixturePkgDir, "bin/cli.js"),
      `console.log("fixture-ok:" + process.argv.slice(2).join(","));\n`
    );
    const { stdout: packOut } = await execute(
      "npm",
      ["pack", "--pack-destination", directory, fixturePkgDir],
      { windowsHide: true }
    );
    const tarball = join(directory, packOut.trim().split(/\r?\n/).at(-1));
    const toolsRoot = join(directory, "tools");

    let preparedCount = 0;
    const spec = {
      packageName: "hither-fixture-tool",
      version: "1.0.0",
      spec: tarball,
      errorPrefix: "fixture",
      prepare: async (pkgDir) => {
        preparedCount++;
        assert.ok(existsSync(join(pkgDir, "bin/cli.js")));
      },
      resolveCommand: (pkgDir, args) => ({
        executable: runtimeNode(),
        args: [join(pkgDir, "bin/cli.js"), ...args],
      }),
    };

    // Seed an older version to verify pruning after successful install
    const oldDir = join(toolsRoot, "hither-fixture-tool@0.9.0");
    await mkdir(oldDir, { recursive: true });
    await writeFile(join(oldDir, ".ready"), "0.9.0\n");

    assert.equal(
      cachedBundledTool(spec, ["hi"], toolsRoot),
      undefined,
      "Uncached tool returns undefined synchronously"
    );

    // Concurrent first calls share one install and fast-fail if fastFailMs is tiny
    await assert.rejects(
      ensureBundledTool(spec, ["hello"], { root: toolsRoot, fastFailMs: 1 }),
      /fixture_installing/,
      "Slow first install fast-fails with *_installing while continuing"
    );
    const [cmd1, cmd2] = await Promise.all([
      ensureBundledTool(spec, ["one"], { root: toolsRoot, fastFailMs: 30_000 }),
      ensureBundledTool(spec, ["two"], { root: toolsRoot, fastFailMs: 30_000 }),
    ]);
    assert.equal(preparedCount, 1, "Concurrent calls share one install");
    assert.ok(
      existsSync(join(toolDirectory(spec, toolsRoot), ".ready")),
      "Atomic install writes .ready marker"
    );
    assert.equal(
      existsSync(oldDir),
      false,
      "Older tool version is pruned after successful install"
    );

    const cached = cachedBundledTool(spec, ["sync"], toolsRoot);
    assert.ok(cached, "Installed tool resolves synchronously from cache");
    const { stdout: runOut } = await execute(cmd1.executable, cmd1.args, {
      windowsHide: true,
    });
    assert.equal(runOut.trim(), "fixture-ok:one");
    const { stdout: runOut2 } = await execute(cmd2.executable, cmd2.args, {
      windowsHide: true,
    });
    assert.equal(runOut2.trim(), "fixture-ok:two");

    // Failed install clears memoized error so next call retries
    const brokenSpec = {
      ...spec,
      version: "2.0.0",
      spec: join(directory, "does-not-exist.tgz"),
    };
    await assert.rejects(
      ensureBundledTool(brokenSpec, [], {
        root: toolsRoot,
        fastFailMs: 30_000,
      }),
      "Missing tarball rejects install"
    );
    const repairedSpec = { ...brokenSpec, spec: tarball };
    const repaired = await ensureBundledTool(repairedSpec, ["retry"], {
      root: toolsRoot,
      fastFailMs: 30_000,
    });
    const { stdout: retryOut } = await execute(
      repaired.executable,
      repaired.args,
      { windowsHide: true }
    );
    assert.equal(retryOut.trim(), "fixture-ok:retry");

    // A failure that finishes after a fast-fail reaches the next caller once, then retries.
    const lateSpec = {
      ...spec,
      version: "3.0.0",
      spec: join(directory, "also-missing.tgz"),
    };
    await assert.rejects(
      ensureBundledTool(lateSpec, [], { root: toolsRoot, fastFailMs: 1 }),
      /fixture_installing/
    );
    await assert.rejects(
      ensureBundledTool(lateSpec, [], { root: toolsRoot, fastFailMs: 30_000 }),
      /fixture_install_failed/,
      "The background install failure is reported to the next caller"
    );
    const lateRetry = await ensureBundledTool(
      { ...lateSpec, spec: tarball },
      ["late"],
      { root: toolsRoot, fastFailMs: 30_000 }
    );
    assert.ok(lateRetry, "A call after the reported failure installs again");
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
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
