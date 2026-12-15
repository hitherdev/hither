import assert from "node:assert/strict";
import { fork, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { test } from "vite-plus/test";

import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

test("local control authenticates and validates requests before dispatch", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-local-control-"));
  process.env.HITHER_STATE_DIR = state;
  const { startLocalControl, contactHelper } =
    await import("../../src/helper/local-control.ts");
  const { localControl } = await import("../../src/helper/local-actions.ts");
  const { readConfig } = await import("../../src/helper/state.ts");
  await writeFile(
    join(state, "device.json"),
    JSON.stringify({
      url: "https://example.invalid",
      deviceId: "fixture",
      name: "Fixture",
      token: "fixture-only",
    })
  );
  await assert.rejects(contactHelper("status", {}), /Hither isn't running/);
  const close = await startLocalControl(
    localControl(readConfig, () => "offline")
  );
  try {
    await assert.rejects(
      startLocalControl(localControl(readConfig, () => "offline")),
      /helper_already_running/
    );
    const endpoint = JSON.parse(
      await readFile(join(state, "local-control.json"), "utf-8")
    );
    const send = async (message) => {
      const socket = createConnection({
        host: "127.0.0.1",
        port: endpoint.port,
        allowHalfOpen: true,
      });
      socket.once("connect", () => socket.end(message));
      const chunks = [];
      for await (const chunk of socket) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString("utf-8");
    };
    assert.deepEqual(await contactHelper("sessions.list", {}), {
      pid: process.pid,
      sessions: [],
    });
    assert.equal((await contactHelper("status", {})).state, "offline");
    assert.equal(
      await send(
        JSON.stringify({
          key: "00".repeat(32),
          operation: "sessions.list",
          input: {},
        })
      ),
      ""
    );
    for (const message of [
      "{",
      " ".repeat(16 * 1024 + 1),
      JSON.stringify({ operation: "sessions.list", input: {} }),
    ]) {
      assert.equal(
        await send(message),
        "",
        "unauthenticated malformed input closes silently"
      );
    }
    await rm(join(state, "device.json"));
    assert.equal((await contactHelper("status", {})).state, "unpaired");
    assert.equal((await contactHelper("status", {})).deviceId, null);
    for (const message of [
      JSON.stringify({
        key: endpoint.key,
        operation: "removed.operation",
        input: {},
      }),
      JSON.stringify({
        key: endpoint.key,
        operation: "sessions.kill",
        input: { sessionId: "not-a-handle" },
      }),
      JSON.stringify({
        key: endpoint.key,
        operation: "sessions.list",
        input: { unexpected: true },
      }),
      JSON.stringify({
        key: endpoint.key,
        operation: "setup.connect",
        input: { link: "hither://connect?code=C-123456789ABC&injected=true" },
      }),
      JSON.stringify({
        key: endpoint.key,
        operation: "sessions.list",
        input: {},
        extra: true,
      }),
    ]) {
      assert.equal(JSON.parse(await send(message)).ok, false);
    }
    assert.deepEqual(await contactHelper("sessions.list", {}), {
      pid: process.pid,
      sessions: [],
    });
    if (process.platform === "linux") {
      const originalPlatform = Object.getOwnPropertyDescriptor(
        process,
        "platform"
      );
      // A release ships its tools; a missing one reads as unknown, never installs.
      const tools = join(state, "tools");
      const binaries = join(tools, "agent-desktop", "bin");
      const log = join(state, "privacy-commands.jsonl");
      const previousTools = process.env.HITHER_TOOLS_DIR;
      process.env.HITHER_TOOLS_DIR = tools;
      try {
        Object.defineProperty(process, "platform", { value: "darwin" });
        const unavailable = await contactHelper("privacy.status", {});
        assert.equal(unavailable.length, 2);
        assert.ok(unavailable.every((row) => row.state === "unknown"));
        await assert.rejects(stat(tools), { code: "ENOENT" });
        await mkdir(binaries, { recursive: true });
        // The native adapter substitute records the actual command at the OS boundary.
        const native = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(JSON.stringify({data:{accessibility:{state:"granted"},screen_recording:{state:"denied"}}}));
`;
        for (const name of [
          `agent-desktop-darwin-${process.arch}`,
          `agent-desktop-win32-${process.arch}.exe`,
        ]) {
          const path = join(binaries, name);
          await writeFile(path, native);
          await chmod(path, 0o755);
        }
        const mac = await contactHelper("privacy.status", {});
        assert.equal(mac[0].state, "granted");
        assert.equal(mac[1].state, "denied");
        assert.match(mac[1].settingsUrl, /Privacy_ScreenCapture$/);
        Object.defineProperty(process, "platform", { value: "win32" });
        const windows = await contactHelper("privacy.status", {});
        assert.equal(windows[0].state, "granted");
        assert.equal(windows[0].settingsUrl, undefined);
        assert.equal(
          windows[1].settingsUrl,
          "ms-settings:privacy-graphicscaptureprogrammatic"
        );
        assert.deepEqual(
          (await readFile(log, "utf-8")).trim().split("\n").map(JSON.parse),
          [["permissions"], ["permissions"]]
        );
      } finally {
        Object.defineProperty(process, "platform", originalPlatform);
        if (previousTools === undefined) {
          delete process.env.HITHER_TOOLS_DIR;
        } else {
          process.env.HITHER_TOOLS_DIR = previousTools;
        }
      }
    }
    if (process.platform !== "win32") {
      assert.equal((await stat(state)).mode & 0o777, 0o700);
      assert.equal(
        (await stat(join(state, "local-control.json"))).mode & 0o777,
        0o600
      );
    }
  } finally {
    await close();
    await assert.rejects(contactHelper("status", {}), /Hither isn't running/);
    await rm(state, { recursive: true, force: true });
  }
});

test("one helper owns a state directory through concurrent starts and crash recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-control-ownership-"));
  const children = [];
  const file = join(directory, "helper.mjs");
  await bundleTest(
    {
      ...virtualEntry(`
      import { startLocalControl } from "./src/helper/local-control.ts";
      import { localControl } from "./src/helper/local-actions.ts";
      import { readConfig, stateDir } from "./src/helper/state.ts";
      import { DatabaseSync } from "node:sqlite";
      import { join } from "node:path";
      import { localCommand } from "./src/helper/local-cli.ts";
      import { openDeepLink } from "./src/helper/deep-link.ts";
      if (process.argv[2]) {
        if (process.argv[2] === "open") await openDeepLink(process.argv[3]);
        else await localCommand(process.argv.slice(2));
      } else {
      let close;
      let reader;
      process.on("message", message => {
        if (message === "read") {
          reader = new DatabaseSync(join(stateDir, "helper.lock"));
          reader.exec("BEGIN; SELECT * FROM sqlite_schema");
          process.send({ reading: true });
        }
        if (message === "start") {
          startLocalControl(localControl(readConfig, () => "offline")).then(result => {
            close = result;
            process.send({ ready: true });
          }).catch(error => {
            process.send({ error: error.message });
            process.disconnect();
          });
        }
        if (message === "stop" && reader) {
          reader.close();
          process.disconnect();
        } else if (message === "stop") {
          close().then(() => process.disconnect()).catch(error => { console.error(error); process.exitCode = 1; process.disconnect(); });
        }
      });
      process.send({ loaded: true });
      }
    `),
      platform: "node",
    },
    { format: "es", file, codeSplitting: false }
  );
  const start = async () => {
    const child = fork(file, [], {
      env: { ...process.env, HITHER_STATE_DIR: directory },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    children.push(child);
    const [loaded] = await once(child, "message");
    assert.equal(loaded.loaded, true);
    return child;
  };
  try {
    const reader = await start();
    const reading = once(reader, "message");
    reader.send("read");
    assert.deepEqual((await reading)[0], { reading: true });
    const pair = await Promise.all([start(), start()]);
    const verdicts = pair.map(async (child) => once(child, "message"));
    for (const child of pair) {
      child.send("start");
    }
    const results = (await Promise.all(verdicts)).map(([message]) => message);
    assert.equal(
      results.filter((result) => result.ready).length,
      1,
      `simultaneous starts must elect exactly one helper: ${JSON.stringify(results)}`
    );
    assert.equal(
      results.filter((result) => result.error === "helper_already_running")
        .length,
      1
    );
    const readerExited = once(reader, "exit");
    reader.send("stop");
    await readerExited;
    const winner = pair[results.findIndex((result) => result.ready)];
    if (process.platform === "linux") {
      const profile = crypto.randomUUID();
      const root = join(directory, "browser-profiles", profile);
      await mkdir(join(root, "data"), { recursive: true });
      await writeFile(
        join(root, "profile.json"),
        JSON.stringify({
          id: profile,
          name: "Fixture",
          source: "firefox",
          importedAt: new Date().toISOString(),
          executable: process.execPath,
        })
      );
      const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
      const cli = spawn(
        "script",
        [
          "-q",
          "-e",
          "-c",
          [process.execPath, file, "browser", "remove", profile]
            .map(quote)
            .join(" "),
          "/dev/null",
        ],
        {
          env: {
            ...process.env,
            HITHER_STATE_DIR: directory,
            DISPLAY: "",
            WAYLAND_DISPLAY: "",
          },
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
      children.push(cli);
      const exited = once(cli, "exit");
      let output = "";
      let answered = false;
      cli.stdout.on("data", (chunk) => {
        output += chunk;
        if (!answered && output.includes("[y/N]")) {
          answered = true;
          cli.stdin.write("y\n");
        }
      });
      cli.stderr.on("data", (chunk) => {
        output += chunk;
      });
      const [code] = await exited;
      assert.equal(code, 0, output);
      assert.equal(
        answered,
        true,
        "headless removal asks in the invoking terminal"
      );
      await assert.rejects(stat(root), { code: "ENOENT" });
    }
    const crashed = once(winner, "exit");
    winner.kill("SIGKILL");
    await crashed;
    const execute = promisify(execFile);
    const cliEnv = { ...process.env, HITHER_STATE_DIR: directory };
    const unpaired = JSON.parse(
      (await execute(process.execPath, [file, "status"], { env: cliEnv }))
        .stdout
    );
    assert.equal(unpaired.state, "stopped");
    assert.equal(unpaired.deviceId, null);
    const calls = [];
    const api = createHttpServer((request, response) => {
      calls.push(request.url);
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify(
          request.url === "/api/pairings/inspect"
            ? {
                agentName: "Bootstrap fixture",
                permissions: {
                  read: "all",
                  write: "off",
                  terminal: "off",
                  browser: false,
                  desktop: false,
                  mcp: false,
                },
                accessExpiresAt: null,
                requestedAccess: "Files only",
              }
            : { revoked: true }
        )
      );
    });
    api.listen(0, "127.0.0.1");
    await once(api, "listening");
    try {
      await writeFile(
        join(directory, "device.json"),
        JSON.stringify({
          deviceId: "saved-device",
          name: "Saved machine",
          token: "fixture-only",
          url: `http://127.0.0.1:${api.address().port}`,
        })
      );
      const saved = JSON.parse(
        (await execute(process.execPath, [file, "status"], { env: cliEnv }))
          .stdout
      );
      assert.equal(saved.state, "stopped");
      assert.equal(saved.deviceId, "saved-device");
      await execute(process.execPath, [file, "revoke"], { env: cliEnv });
      assert.deepEqual(calls, ["/api/device/revoke"]);
      if (process.platform === "linux") {
        // Windows passes a clicked link on with a slash after the host.
        for (const link of [
          "hither://connect?code=C-123456789ABC",
          "hither://connect/?code=C-123456789ABC",
        ]) {
          calls.length = 1;
          await assert.rejects(
            execute(process.execPath, [file, "open", link], {
              env: {
                ...cliEnv,
                HITHER_URL: `http://127.0.0.1:${api.address().port}`,
                DISPLAY: "",
                WAYLAND_DISPLAY: "",
              },
            }),
            (error) => error.code === 1
          );
          assert.deepEqual(
            calls.slice(1),
            ["/api/pairings/inspect", "/api/pairings/deny"],
            `a stopped helper reaches local setup and preserves refusal: ${link}`
          );
        }
      }
      await assert.rejects(readFile(join(directory, "device.json")), {
        code: "ENOENT",
      });
    } finally {
      await new Promise((resolve) => api.close(resolve));
    }
    await writeFile(join(directory, "local-control.json"), "{truncated");
    const replacement = await start();
    const ready = once(replacement, "message");
    replacement.send("start");
    assert.deepEqual(
      (await ready)[0],
      { ready: true },
      "a dead owner and truncated endpoint must not prevent recovery"
    );
    const stopped = once(replacement, "exit");
    replacement.send("stop");
    await stopped;
    await assert.rejects(readFile(join(directory, "local-control.json")), {
      code: "ENOENT",
    });
    let connections = 0;
    const unrelated = createServer((socket) => {
      connections++;
      socket.end("not a helper");
    });
    unrelated.listen(0, "127.0.0.1");
    await once(unrelated, "listening");
    try {
      await writeFile(
        join(directory, "local-control.json"),
        JSON.stringify({ port: unrelated.address().port, key: "00".repeat(32) })
      );
      const fresh = await start();
      const freshReady = once(fresh, "message");
      fresh.send("start");
      assert.deepEqual((await freshReady)[0], { ready: true });
      assert.equal(
        connections,
        0,
        "ownership does not depend on probing a stale port"
      );
      const exited = once(fresh, "exit");
      fresh.send("stop");
      await exited;
    } finally {
      await new Promise((resolve) => unrelated.close(resolve));
    }
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")(
  "a window click sends only the row, and the window hears how it went",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "hither-ui-stale-"));
    const file = join(scratch, "helper.mjs");
    const binary = join(scratch, "hither-ui");
    // The native UI substitute presses the Browser turn-off action it was
    // shown, after the dashboard already turned Browser off.
    await writeFile(
      binary,
      `#!${process.execPath}
const { createInterface } = require("node:readline");
let clicked = false;
createInterface({input:process.stdin}).on("line", line => {
  const message = JSON.parse(line);
  const press = target => console.log(JSON.stringify({type:"intent",intent:"action",target}));
  if (message.type === "done" && message.target === "update-check" && message.notice === "Hither is up to date.") press(clicked);
  if (message.type !== "view" || clicked) return;
  for (const agent of message.view.agents) {
    const action = agent.actions.find(a => a.id.startsWith("permission:browser:"));
    if (action) {
      clicked = action.id;
      press("update-check");
    }
  }
});
console.log(JSON.stringify({type:"ready",protocol:1}));
`
    );
    await chmod(binary, 0o755);
    await bundleTest(
      virtualEntry(`
    import { startUi } from "./src/helper/ui.ts";
    const permissions = {read:"off",write:"off",terminal:"off",browser:false,mcp:false,desktop:false};
    let lists = 0;
    startUi({name:"Fixture",url:"https://example.invalid"}, {state:"connected"}, async (operation, input) => {
      if (operation === "connections.list") return {notifyAgents:true,account:null,connections:[{grantId:"11111111-1111-4111-8111-111111111111",agentName:"Agent",expiresAt:null,mcpServers:null,folders:{allow:[],block:[]},grantedBy:null,permissions:{...permissions,browser:lists++ === 0}}]};
      if (operation === "connections.permissions") {
        process.send(input);
        setImmediate(() => process.exit(0));
        return {permissions};
      }
      if (operation === "update.check") return "current";
      if (operation === "browser.menu") return {title:"Browser"};
      if (operation === "extensions.list") return {connections:[]};
      if (operation === "privacy.status") return [];
      return {appVersion:null,state:"connected",name:"Fixture",updateStaged:false};
    });
  `),
      {
        file,
        format: "esm",
        banner:
          'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
      }
    );
    const child = fork(file, [], {
      silent: true,
      env: {
        ...process.env,
        DISPLAY: ":fixture",
        HITHER_NO_TRAY: "",
        HITHER_UI_EXECUTABLE: binary,
        HITHER_STATE_DIR: join(scratch, "state"),
      },
    });
    const exited = once(child, "exit");
    try {
      const [chosen] = await Promise.race([
        once(child, "message"),
        exited.then(([code]) => {
          throw new Error(`ui_fixture_exited: ${code}`);
        }),
      ]);
      // The helper applies the row to the grant it reads in the same request.
      assert.deepEqual(chosen, {
        grantId: "11111111-1111-4111-8111-111111111111",
        row: "browser",
        enabled: false,
      });
    } finally {
      child.kill();
      await exited;
      await rm(scratch, { recursive: true, force: true });
    }
  }
);
