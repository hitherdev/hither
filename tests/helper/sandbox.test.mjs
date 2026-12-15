import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { bundleTest } from "../support/rolldown.mjs";

test("sandbox", async () => {
  // Run commands against an isolated home so no real credentials are involved.
  // Outside the temp folder, which the sandbox always leaves writable.
  await mkdir("dist", { recursive: true });
  const root = await mkdtemp(join(process.cwd(), "dist", "sandbox-test-"));
  const home = join(root, "home");
  process.env.HOME = home;
  process.env.HITHER_STATE_DIR = join(home, ".hither");
  process.env.HITHER_TEST_SECRET = "synthetic-environment-credential";
  process.env.CODEX_HOME = join(home, ".codex");
  const server = createServer((_, response) => response.end("local service"));
  let stopSandbox = async () => {};
  try {
    for (const dir of [
      ".ssh",
      ".hither",
      ".codex",
      ".cursor",
      "Documents",
      "Shared",
      "Private",
    ]) {
      await mkdir(join(home, dir), { recursive: true });
    }
    await writeFile(join(home, ".ssh", "id_ed25519"), "secret key");
    await writeFile(
      join(home, ".codex", "auth.json"),
      "synthetic-codex-credential"
    );
    await writeFile(join(home, "Documents", "notes.txt"), "plain notes");
    await writeFile(join(home, ".hither", "device.json"), "device token");
    const sandbox = await import("../../src/helper/terminal/sandbox.ts");
    stopSandbox = sandbox.stopSandbox;
    for (const address of [
      "127.0.0.2",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "100.64.0.1",
      "169.254.1.1",
      "localhost",
      "[::1]",
      "[fc00::1]",
      "[fd12::1]",
      "[fe80::1]",
      "[febf::1]",
    ]) {
      const result = sandbox.describeBlocks(
        "synthetic",
        `connect ECONNREFUSED ${address}:44011`
      );
      assert.equal(
        result.sandbox.blocked,
        true,
        `Connection failures to private destination ${address} are reported as blocked`
      );
      assert.ok(
        result.stderr.includes("port 44011"),
        "Network violations preserve the destination port"
      );
    }
    for (const address of [
      "8.8.8.8",
      "2001:fe80::1",
      "2001::1",
      "172.32.0.1",
      "100.128.0.1",
      "[2606:4700::1111]",
    ]) {
      assert.equal(
        sandbox.describeBlocks(
          "synthetic",
          `Failed to connect to ${address} port 80`
        ).sandbox.blocked,
        false,
        `Public destination ${address} is not described as a sandbox refusal`
      );
    }
    assert.equal(
      sandbox.describeBlocks("synthetic", "Read 127.0.0.1 successfully").sandbox
        .blocked,
      false,
      "A local address without a connection failure is not a violation"
    );
    const { sandboxAvailable, allowSandboxHost, sandboxNetwork } = sandbox;
    const { createResolvedAddressGuard } = await import(
      join(
        process.cwd(),
        "node_modules/@anthropic-ai/sandbox-runtime/dist/sandbox/resolved-address-guard.js"
      )
    );
    for (const host of [
      "127.0.0.1",
      "[::1]",
      "::ffff:127.0.0.1",
      "10.0.0.1",
      "100.101.1.2",
      "fd7a:115c:a1e0::1",
      "169.254.169.254",
      "8.8.8.8",
      "2001:fe80::1",
      "2001::1",
      "localhost",
      "x.localhost",
    ]) {
      assert.equal(allowSandboxHost({ host }), false, host);
    }
    assert.equal(allowSandboxHost({ host: "example.com" }), true);
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "100.101.1.2",
      "fd7a:115c:a1e0::1",
      "198.18.0.1",
      "fec0::1",
    ]) {
      const guard = createResolvedAddressGuard({
        ...sandboxNetwork,
        localAddresses: () => [],
        resolve: (_host, _options, done) =>
          done(null, [{ address, family: address.includes(":") ? 6 : 4 }]),
      });
      await assert.rejects(
        new Promise((resolve, reject) =>
          guard.lookupFor(80)("fixture.example", {}, (error, result) => {
            if (error) {
              reject(error);
            } else {
              resolve(result);
            }
          })
        )
      );
    }
    if (!sandboxAvailable()) {
      if (process.env.CI) {
        throw new Error("Terminal sandbox must be available in CI");
      }
      console.log(
        "SKIP: terminal sandbox unavailable here (needs macOS, or Linux with bubblewrap, socat and ripgrep)"
      );
      process.exit(0);
    }
    const { execSession, sessionOperation } =
      await import("../../src/helper/terminal/sessions.ts");
    const execCommand = async (command, cwd, timeoutMs, policy) =>
      await execSession(
        {
          id: crypto.randomUUID(),
          operation: "shell.exec",
          args: { command, cwd, timeoutMs, yieldMs: 20_000 },
          policy,
        },
        async () => {}
      );
    const policy = ({ permissions = {}, ...extra } = {}) => ({
      permissions: {
        read: "all",
        write: "all",
        terminal: "sandboxed",
        browser: false,
        mcp: false,
        desktop: false,
        ...permissions,
      },
      allow: [],
      block: [],
      authority: "test",
      ...extra,
    });
    const run = async (command, extra) =>
      await execCommand(command, home, 30_000, policy(extra));

    if (process.platform === "linux") {
      const call = async (operation, args) =>
        await sessionOperation({
          id: crypto.randomUUID(),
          operation,
          args,
          policy: policy(),
        });
      // Exercise the race between an immediate kill and bwrap creating its group.
      for (let attempt = 0; attempt < 8; attempt++) {
        const { sessionId } = await call("shell.start", {
          command: "sleep 60",
          cwd: home,
        });
        assert.equal(
          (await call("shell.kill", { sessionId })).status,
          "killed"
        );
      }
    }

    const read = await run("cat Documents/notes.txt");
    assert.equal(read.stdout, "plain notes", "ordinary files stay readable");
    assert.equal(read.sandbox.mode, "sandboxed", "sandboxed by default");

    assert.match(read.sandbox.explanation, /approval on the machine/);
    assert.doesNotMatch(read.sandbox.explanation, /dashboard/);
    const temporary = await run("echo temporary", { temporary: true });
    assert.match(
      temporary.sandbox.explanation,
      /requires a signed-in connection/
    );
    assert.doesNotMatch(
      temporary.sandbox.explanation,
      /approval on the machine/
    );

    const secret = await run("cat .ssh/id_ed25519");
    assert.notEqual(secret.exitCode, 0);
    assert.doesNotMatch(secret.stdout, /secret key/, "credentials are hidden");

    const state = await run("cat .hither/device.json");
    assert.doesNotMatch(state.stdout, /device token/, "helper state is hidden");
    const codex = await run("cat .codex/auth.json");
    assert.notEqual(codex.exitCode, 0);
    assert.doesNotMatch(codex.stdout, /synthetic-codex-credential/);
    const environment = await run("env");
    assert.doesNotMatch(environment.stdout, /synthetic-environment-credential/);

    assert.match(
      environment.stdout,
      /HTTPS_PROXY=/,
      "runtime proxy settings survive"
    );
    for (const path of [
      ".ssh/authorized_keys",
      ".hither/activity.jsonl",
      ".cursor/mcp.json",
    ]) {
      await writeFile(join(home, path), "unchanged");
      const attempt = await run(`echo changed > ${path}`);
      // Linux writes to the private tmpfs may succeed but cannot alter host files.
      if (process.platform === "darwin") {
        assert.notEqual(attempt.exitCode, 0, path);
      }
      assert.equal(await readFile(join(home, path), "utf-8"), "unchanged");
    }
    const write = await run(
      "echo hi > Documents/new.txt && cat Documents/new.txt"
    );
    assert.equal(write.stdout.trim(), "hi", "home is writable without folders");

    const profile = await run("echo evil >> .bashrc");
    assert.notEqual(profile.exitCode, 0, "startup files are protected");

    const scoped = policy({
      allow: [join(home, "Shared")],
      permissions: { write: "selected" },
    });
    const outside = await execCommand(
      "echo x > Private/file.txt",
      home,
      30_000,
      scoped
    );
    assert.notEqual(outside.exitCode, 0, "writes stay inside approved folders");
    const inside = await execCommand(
      "echo x > Shared/file.txt",
      home,
      30_000,
      scoped
    );
    assert.equal(inside.exitCode, 0);
    assert.equal(
      await readFile(join(home, "Shared", "file.txt"), "utf-8"),
      "x\n"
    );

    await mkdir(join(home, "Shared", "app"), { recursive: true });
    await writeFile(join(home, "Shared", "app", ".env"), "API_KEY=real");
    await writeFile(join(home, "Shared", "app", ".env.example"), "API_KEY=");
    const envFile = await run("cat Shared/app/.env");
    assert.doesNotMatch(envFile.stdout, /real/, ".env is hidden by default");
    const template = await run("cat Shared/app/.env.example");
    assert.equal(template.stdout, "API_KEY=", ".env.example stays readable");
    const narrowed = policy({
      allow: [join(home, "Shared")],
      block: [join(home, "Shared", "app")],
      permissions: { read: "selected", write: "off" },
    });
    const reads = await execCommand(
      "cat Shared/file.txt; cat Documents/notes.txt; cat Shared/app/.env.example",
      home,
      30_000,
      narrowed
    );
    assert.equal(
      reads.stdout,
      "x\n",
      "selected reads reach only allowed folders, minus blocked ones"
    );
    const readOnly = await execCommand(
      "echo y > Shared/file.txt",
      home,
      30_000,
      narrowed
    );
    assert.notEqual(readOnly.exitCode, 0, "write off allows no home writes");

    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address();
    for (const host of ["127.0.0.1", "localhost", "2130706433"]) {
      const result = await run(
        `curl --noproxy '' --silent --show-error --fail --max-time 3 http://${host}:${port}`
      );
      assert.notEqual(result.exitCode, 0, host);
      assert.doesNotMatch(result.stdout, /local service/);
      assert.match(result.stderr, /403|denied|Forbidden/i);
    }
    const probe = `node -e "fetch('http://127.0.0.1:${port}').then(r=>r.text()).then(t=>console.log(t),()=>process.exit(3))"`;
    const local = await run(probe);
    assert.doesNotMatch(
      local.stdout,
      /local service/,
      "local services blocked"
    );

    // The runtime's signal listeners must not stop the helper from exiting.
    await bundleTest(
      {
        input: "src/helper/terminal/sessions.ts",
        platform: "node",
      },
      {
        file: join(root, "daemon-shell.mjs"),
        format: "es",
        codeSplitting: false,
        banner:
          "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
      }
    );
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { execSession } = await import(${JSON.stringify(join(root, "daemon-shell.mjs"))});
      await execSession({ id: crypto.randomUUID(), operation: "shell.exec", args: { command: "true", yieldMs: 10000 }, policy: { permissions: {"read": "off", "write": "off", "terminal": "off", "browser": false, "mcp": false}, allow: [], block: [], authority: "x" } }, async () => {});
      console.log("ready");
      setInterval(() => {}, 1000);`,
      ],
      { env: process.env, stdio: ["ignore", "pipe", "inherit"] }
    );
    await once(child.stdout, "data");
    child.kill("SIGTERM");
    let code;
    let signal;
    try {
      [code, signal] = await once(child, "exit", {
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      child.kill("SIGKILL");
      code = "timeout";
    }
    assert.equal(code, 143, `helper exits on SIGTERM (got ${code} ${signal})`);

    const full = await run("cat .ssh/id_ed25519", {
      permissions: { ...policy.permissions, terminal: "full" },
    });
    assert.equal(full.stdout, "secret key", "full access is explicit");
    assert.equal(full.sandbox, undefined);
    console.log(
      "PASS: sandboxed Terminal by default, hidden credentials and helper state, folder-scoped writes, protected startup files, blocked local services, SIGTERM still stops the helper, explicit full access"
    );
  } finally {
    await stopSandbox();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
