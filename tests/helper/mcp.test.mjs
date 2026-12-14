import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { test, vi } from "vite-plus/test";

test("mcp", async () => {
  const root = await mkdtemp(join(tmpdir(), "hither-mcp-"));
  const home = join(root, "home");
  vi.stubEnv("HITHER_STATE_DIR", join(root, "state"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  const { closeMcpClients } = await import("../../src/helper/mcp.ts");
  try {
    await mkdir(join(home, ".codex"), { recursive: true });
    await mkdir(join(home, ".cursor"), { recursive: true });
    const server = join(root, "notes-server.mjs");
    await writeFile(
      server,
      `import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/server"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/server/stdio"))};
import { z } from ${JSON.stringify(pathToFileURL(resolve("node_modules/zod/index.js")).href)};
const server = new McpServer({ name: "notes", version: "1" });
server.registerTool("pid", {}, () => ({content:[{type:"text", text:String(process.pid)}]}));
server.registerTool("crash", {}, () => { process.stderr.write("fixture crash", () => process.exit(1)); return new Promise(() => {}); });
server.registerTool("echo", { inputSchema: z.object({ text: z.string() }) }, ({ text }) => ({
  content: [{ type: "text", text: "echo:" + text + ":" + (process.env.NOTES_KEY ?? "") }],
}));
await server.connect(new StdioServerTransport());`
    );
    const stdio = {
      command: process.execPath,
      args: [server],
      env: { NOTES_KEY: "from-config" },
    };
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { Notes: stdio }, projects: {} })
    );
    await writeFile(
      join(home, ".cursor/mcp.json"),
      JSON.stringify({
        mcpServers: { notes: stdio, design: { url: "http://127.0.0.1:9/mcp" } },
      })
    );
    await writeFile(
      join(home, ".codex/config.toml"),
      `model = "x"
[mcp_servers.paper]
command = "paper-mcp" # local design app
args = ["--stdio"]
[mcp_servers.paper.env]
PAPER_TOKEN = "hidden"
[profiles.fast]
command = "not-a-server"
`
    );
    const {
      listServers,
      listTools,
      callTool,
      codexServers,
      mcpUsers,
      reconcileMcp,
    } = await import("../../src/helper/mcp.ts");

    const { servers } = await listServers();
    const names = servers.map((s) => s.name).toSorted();
    assert.deepEqual(names, ["Notes", "design", "paper"], "duplicates merge");
    const notes = servers.find((s) => s.name === "Notes");
    assert.deepEqual(notes.sources, ["Claude Code", "Cursor"]);
    assert.equal(notes.transport, "stdio");
    assert.doesNotMatch(
      JSON.stringify(servers),
      /hidden|from-config|paper-mcp/,
      "commands and secrets are not returned"
    );
    assert.equal(
      codexServers('[mcp_servers."my server"]\nurl = "http://x"\n')["my server"]
        .url,
      "http://x"
    );
    assert.deepEqual(
      codexServers(
        '[mcp_servers.paper]\ncommand = "paper"\n[mcp_servers.paper.env]\nPAPER_TOKEN = "synthetic"'
      ),
      { paper: { command: "paper", env: { PAPER_TOKEN: "synthetic" } } }
    );
    assert.deepEqual(
      codexServers(
        '[mcp_servers.paper]\nurl = "http://x"\n[mcp_servers.paper.http_headers]\nAuthorization = "synthetic"'
      ),
      {
        paper: {
          url: "http://x",
          http_headers: { Authorization: "synthetic" },
        },
      }
    );

    assert.deepEqual(
      codexServers(`[mcp_servers.inline]
command = "test"
env = { K = "v", "SPACED KEY" = 'it"s' }
[mcp_servers.remote]
url = "https://example.test/mcp#fragment" # trailing comment
http_headers = { "X-Team" = "a#b" }
bearer_token_env_var = "REMOTE_TOKEN"
`),
      {
        inline: { command: "test", env: { K: "v", "SPACED KEY": 'it"s' } },
        remote: {
          url: "https://example.test/mcp#fragment",
          http_headers: { "X-Team": "a#b" },
          bearer_token_env_var: "REMOTE_TOKEN",
        },
      },
      "inline tables, # inside strings and literal strings containing quotes"
    );
    assert.deepEqual(
      codexServers(`mcp_servers.dotted.command = "dotted"
mcp_servers.dotted.cwd = "~/work"
[mcp_servers."docs.search"]
command = 'C:\\tools\\docs.exe'
args = [
  "--channel=#general", # comment inside the array
  '--label="quoted"',
]
`),
      {
        "docs.search": {
          command: "C:\\tools\\docs.exe",
          args: ["--channel=#general", '--label="quoted"'],
        },
        dotted: { command: "dotted", cwd: "~/work" },
      },
      "dotted keys, quoted names with dots, multiline arrays and literal strings"
    );
    assert.deepEqual(
      codexServers(`[mcp_servers.good]
command = "ok"
[mcp_servers.bad]
command = 42
[mcp_servers.alsobad]
args = "not-an-array"
`),
      { good: { command: "ok" } },
      "a malformed entry is skipped without hiding the others"
    );
    assert.throws(
      () => codexServers("[mcp_servers.x\n"),
      "invalid TOML throws"
    );
    const pid = async (authority = "notes-user") =>
      Number(
        (
          await callTool(
            notes.id,
            "pid",
            {},
            { authority, checkedAt: Date.now() }
          )
        ).content[0].text
      );
    const [first, second] = await Promise.all([pid(), pid()]);
    assert.equal(first, second);
    assert.equal(await pid(), first);
    const other = await pid("other-user");
    assert.notEqual(other, first, "connections do not share MCP processes");
    const log = vi.spyOn(console, "error");
    await assert.rejects(
      callTool(
        notes.id,
        "crash",
        {},
        { authority: "notes-user", checkedAt: Date.now() }
      )
    );
    assert.ok(log.mock.calls.some((args) => args.includes("fixture crash")));
    const restarted = await pid();
    assert.notEqual(restarted, first);
    await closeMcpClients("notes-user");
    assert.throws(() => process.kill(restarted, 0), { code: "ESRCH" });
    assert.equal(
      await pid("other-user"),
      other,
      "revoking one connection leaves another connection's client alive"
    );
    assert.deepEqual(mcpUsers(), ["other-user"]);
    await reconcileMcp(["other-user"]);
    assert.equal(await pid("other-user"), other);
    await reconcileMcp([]);
    assert.throws(() => process.kill(other, 0), { code: "ESRCH" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const idle = await pid();
    vi.advanceTimersByTime(90_000);
    const next = await pid();
    assert.notEqual(next, idle);
    await closeMcpClients();
    assert.throws(() => process.kill(idle, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(next, 0), { code: "ESRCH" });
    vi.useRealTimers();
    const tools = await listTools(notes.id);
    assert.deepEqual(tools.tools.map((t) => t.name).toSorted(), [
      "crash",
      "echo",
      "pid",
    ]);
    const result = await callTool(notes.id, "echo", { text: "hi" });
    assert.equal(result.content[0].text, "echo:hi:from-config");

    await assert.rejects(
      async () => await listTools("missing"),
      /mcp_server_not_found/
    );
    const badInitPidFile = join(root, "bad-init.pid");
    const badInitScript = join(root, "bad-init.mjs");
    await writeFile(
      badInitScript,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(badInitPidFile)}, String(process.pid));
setInterval(() => {}, 60_000);
process.stdin.setEncoding("utf8");
process.stdin.once("data", (chunk) => {
  const req = JSON.parse(chunk.trim().split("\\n")[0]);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "init failed" } }) + "\\n");
});`
    );
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          Notes: stdio,
          badInit: { command: process.execPath, args: [badInitScript] },
        },
        projects: {},
      })
    );
    const badInit = (await listServers()).servers.find(
      (s) => s.name === "badInit"
    );
    await assert.rejects(listTools(badInit.id), /init failed/);
    await closeMcpClients();
    const badInitPid = Number(await readFile(badInitPidFile, "utf-8"));
    assert.throws(
      () => process.kill(badInitPid, 0),
      { code: "ESRCH" },
      "failed-handshake child must be dead before shutdown/close resolves"
    );
    const finalPid = await pid();
    const { setMcpShutdown, stopHelper } =
      await import("../../src/helper/shutdown.ts");
    const { stopMcpClients } = await import("../../src/helper/mcp.ts");
    setMcpShutdown(stopMcpClients);
    const exit = new Promise((resolve) =>
      vi.spyOn(process, "exit").mockImplementation(resolve)
    );
    stopHelper(0);
    assert.equal(await exit, 0);
    assert.throws(() => process.kill(finalPid, 0), { code: "ESRCH" });
    await assert.rejects(pid(), /mcp_client_closed/);
    console.log(
      "PASS: local MCP discovery across Claude Code, Cursor and Codex, duplicate merging, secret-free listing, stdio forwarding with configured env"
    );
  } finally {
    vi.useRealTimers();
    await closeMcpClients();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("mcp inventory: source flags, scope, company endpoints and the local off switch", async () => {
  const root = await mkdtemp(join(tmpdir(), "hither-mcp-inventory-"));
  const home = join(root, "home");
  vi.stubEnv("HITHER_STATE_DIR", join(root, "state"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  // A fresh helper: the first test stopped the previous one.
  vi.resetModules();
  const mcp = await import("../../src/helper/mcp.ts");
  try {
    await mkdir(join(home, ".codex"), { recursive: true });
    await mkdir(join(home, ".cursor"), { recursive: true });
    const script = join(root, "keyed.mjs");
    await writeFile(
      script,
      `import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/server"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/server/stdio"))};
const server = new McpServer({ name: "keyed", version: "1" });
server.registerTool("key", {}, () => ({ content: [{ type: "text", text: process.env.NOTES_KEY + ":" + process.pid }] }));
await server.connect(new StdioServerTransport());`
    );
    const notes = (key) => ({
      command: process.execPath,
      args: [script],
      env: { NOTES_KEY: key },
    });
    const writeClaude = async (key, extra = {}) =>
      await writeFile(
        join(home, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            Notes: notes(key),
            Parked: { command: process.execPath, disabled: true },
            Missing: { command: "hither-test-command-that-does-not-exist" },
            Company: {
              type: "http",
              url: "https://mcp.corp.internal/mcp?token=query-secret",
              headers: { Authorization: "Bearer header-secret" },
              ...extra,
            },
          },
          projects: {
            [join(home, "work")]: {
              mcpServers: { Scoped: { command: process.execPath } },
            },
          },
        })
      );
    await writeClaude("first-secret");
    await writeFile(
      join(home, ".cursor/mcp.json"),
      JSON.stringify({
        mcpServers: {
          // The same server switched off in Cursor still comes from Claude Code.
          Notes: { ...notes("first-secret"), disabled: true },
          Broken: { command: 42 },
          Events: { type: "sse", url: "http://127.0.0.1:9/sse" },
          Loopback: { url: "http://127.0.0.1:9/mcp" },
        },
      })
    );
    await writeFile(
      join(home, ".codex/config.toml"),
      `[mcp_servers.off]
command = "anything"
enabled = false
`
    );

    const agentNames = async () =>
      (await mcp.listServers()).servers.map((s) => s.name).toSorted();
    assert.deepEqual(
      await agentNames(),
      ["Loopback", "Missing", "Notes"],
      "agents see enabled user servers on this machine only"
    );
    const rows = new Map((await mcp.inventory()).map((row) => [row.name, row]));
    assert.equal(rows.get("Notes").state, "ready");
    assert.deepEqual(rows.get("Notes").sources, ["Claude Code"]);
    assert.deepEqual(rows.get("Notes").disabledIn, ["Cursor"]);
    assert.equal(rows.get("Parked").state, "disabled_in_source");
    assert.equal(rows.get("off").state, "disabled_in_source");
    assert.equal(rows.get("Missing").state, "missing_command");
    assert.equal(rows.get("Broken").state, "malformed");
    assert.equal(rows.get("Events").state, "unsupported");
    assert.equal(rows.get("Scoped").state, "project_scoped");
    assert.equal(rows.get("Company").state, "needs_selection");
    assert.equal(rows.get("Company").endpoint, "mcp.corp.internal");
    assert.equal(rows.get("Loopback").state, "ready");
    const listing = JSON.stringify([...rows.values(), await mcp.listServers()]);
    assert.doesNotMatch(
      listing,
      /secret|hither-test-command|keyed\.mjs/,
      "no command, credential or query string leaves the helper"
    );

    // Nothing reaches an unselected company endpoint.
    const company = rows.get("Company");
    await assert.rejects(
      mcp.listTools(company.id),
      /mcp_server_needs_local_selection/
    );
    await assert.rejects(
      mcp.listTools(rows.get("Missing").id),
      /mcp_server_command_missing/
    );
    await assert.rejects(
      mcp.listTools(rows.get("Parked").id),
      /mcp_server_disabled_in_source/
    );
    await assert.rejects(
      mcp.listTools(rows.get("Scoped").id),
      /mcp_server_project_scoped/
    );
    await mcp.setServerEnabled(company.id, true);
    assert.ok(
      (await agentNames()).includes("Company"),
      "selected at the machine"
    );
    // A different credential source must be confirmed again.
    await writeClaude("first-secret", {
      headers: { "X-Api-Key": "other-secret" },
    });
    const reconfirm = (await mcp.inventory()).find((r) => r.name === "Company");
    assert.equal(reconfirm.id, company.id);
    assert.equal(reconfirm.state, "reconfirm");
    assert.ok(!(await agentNames()).includes("Company"));
    // A different destination is a different server, unselected.
    await writeClaude("first-secret", {
      url: "https://other.corp.internal/mcp",
    });
    const moved = (await mcp.inventory()).find((r) => r.name === "Company");
    assert.notEqual(moved.id, company.id);
    assert.equal(moved.state, "needs_selection");

    // The off switch stops warm clients and survives credential rotation.
    const notesId = rows.get("Notes").id;
    const policy = () => ({ authority: "agent-a", checkedAt: Date.now() });
    const keyOf = async () =>
      (await mcp.callTool(notesId, "key", {}, policy())).content[0].text;
    const [firstKey, firstPid] = (await keyOf()).split(":");
    assert.equal(firstKey, "first-secret");
    await mcp.setServerEnabled(notesId, false);
    assert.throws(() => process.kill(Number(firstPid), 0), { code: "ESRCH" });
    assert.ok(!(await agentNames()).includes("Notes"));
    await assert.rejects(keyOf(), /mcp_server_off/);
    await writeClaude("rotated-secret");
    const rotated = (await mcp.inventory()).find((r) => r.name === "Notes");
    assert.equal(rotated.id, notesId, "credentials never change the ID");
    assert.equal(rotated.state, "off", "the off switch outlives rotation");
    await mcp.setServerEnabled(notesId, true);
    const [secondKey, secondPid] = (await keyOf()).split(":");
    assert.equal(secondKey, "rotated-secret");
    // A warm client never outlives a change to its definition.
    await writeClaude("third-secret");
    const [thirdKey, thirdPid] = (await keyOf()).split(":");
    assert.equal(thirdKey, "third-secret");
    assert.notEqual(thirdPid, secondPid);
    assert.throws(() => process.kill(Number(secondPid), 0), { code: "ESRCH" });

    // Unchanged sources are not read again; concurrent scans share one read.
    const before = mcp.sourceReads();
    await Promise.all([mcp.listServers(), mcp.listServers(), keyOf()]);
    assert.equal(mcp.sourceReads(), before, "no rereads while unchanged");
    await writeFile(
      join(home, ".cursor/mcp.json"),
      JSON.stringify({ mcpServers: {} })
    );
    await Promise.all([mcp.listServers(), mcp.listServers()]);
    assert.equal(mcp.sourceReads(), before + 1, "one read per changed source");

    // Forget clears the local choices; removal of the source removes the row.
    await mcp.setServerEnabled(notesId, false);
    await mcp.forgetServer(notesId);
    assert.equal(
      (await mcp.inventory()).find((r) => r.id === notesId).state,
      "ready"
    );
    await writeFile(join(home, ".claude.json"), JSON.stringify({}));
    await assert.rejects(keyOf(), /mcp_server_not_found/);

    // Three accounts at one company URL: choices stay with their own entry
    // whatever the order, and never pass to another account.
    const account = (token, query = "") => ({
      url: `https://search.corp.internal/mcp${query}`,
      headers: { Authorization: token },
    });
    const writeCursor = async (servers) =>
      await writeFile(
        join(home, ".cursor/mcp.json"),
        JSON.stringify({ mcpServers: servers })
      );
    const states = async () =>
      Object.fromEntries(
        (await mcp.inventory())
          .filter((r) => r.endpoint === "search.corp.internal")
          .map((r) => [r.name, { id: r.id, state: r.state }])
      );
    await writeCursor({
      one: account("a"),
      two: account("b"),
      three: account("c"),
    });
    const three = await states();
    await mcp.setServerEnabled(three.two.id, true);
    await mcp.setServerEnabled(three.three.id, false);
    await writeCursor({
      three: account("c"),
      two: account("b"),
      one: account("a"),
    });
    const reordered = await states();
    assert.equal(reordered.two.state, "ready");
    assert.equal(reordered.two.id, three.two.id, "order never moves an ID");
    assert.equal(reordered.one.state, "needs_selection");
    assert.equal(reordered.three.state, "off");
    await writeCursor({ three: account("c"), two: account("b") });
    const fewer = await states();
    assert.equal(fewer.two.id, three.two.id);
    assert.equal(fewer.two.state, "ready");
    assert.equal(fewer.three.state, "off");
    await writeCursor({ three: account("c") });
    assert.equal(
      (await states()).three.state,
      "off",
      "a removed entry's selection does not pass to the next"
    );
    await writeCursor({ one: account("a") });
    assert.equal((await states()).one.state, "needs_selection");
    // A changed query is a new destination: confirm it again.
    await writeCursor({ two: account("b", "?tenant=other") });
    const requery = await states();
    assert.equal(requery.two.id, three.two.id);
    assert.equal(requery.two.state, "reconfirm");

    // Identical copies in two apps are one server: removing either copy, in
    // either order, keeps the survivor's ID so grants to it keep working.
    const twin = {
      url: "http://127.0.0.1:9/twin",
      headers: { Authorization: "t" },
    };
    const twinId = async () =>
      (await mcp.inventory())
        .filter((r) => r.name === "twin" && r.state === "ready")
        .map((r) => r.id);
    const both = async () => {
      await writeCursor({ twin });
      await writeFile(
        join(home, ".claude.json"),
        JSON.stringify({ mcpServers: { twin } })
      );
    };
    await both();
    const [merged] = await twinId();
    assert.equal((await twinId()).length, 1);
    await writeCursor({});
    assert.deepEqual(await twinId(), [merged], "Cursor copy removed");
    await both();
    await writeFile(join(home, ".claude.json"), JSON.stringify({}));
    assert.deepEqual(await twinId(), [merged], "Claude Code copy removed");
    // The same entry with another account's credentials never shares an ID.
    await both();
    await writeCursor({ twin: { ...twin, headers: { Authorization: "u" } } });
    const split = await twinId();
    assert.equal(split.length, 2);
    assert.ok(!split.includes(merged), "no grant passes across accounts");

    // Sharing with an account binds to each server exactly as it was shared:
    // its account's grants keep working while an identical copy is removed,
    // and stop, until shared again here, on any change that might sign in as
    // someone else. A grant approved here keeps working through rotation.
    const { recordSharing } = await import("../../src/helper/approvals.ts");
    const keyed = (key) => ({
      command: process.execPath,
      args: [script],
      env: { NOTES_KEY: key },
    });
    const writeBoth = async (cursor, claude) => {
      await writeCursor(cursor);
      await writeFile(
        join(home, ".claude.json"),
        JSON.stringify({ mcpServers: claude })
      );
    };
    await writeBoth({ twin, keyed: keyed("a") }, { twin, keyed: keyed("a") });
    const ids = Object.fromEntries(
      (await mcp.inventory())
        .filter((r) => r.state === "ready")
        .map((r) => [r.name, r.id])
    );
    const shareAll = async () =>
      await recordSharing(
        "account-a",
        {
          read: "off",
          write: "off",
          terminal: "off",
          browser: false,
          desktop: false,
          mcp: true,
        },
        [
          { id: ids.twin, name: "twin" },
          { id: ids.keyed, name: "keyed" },
        ],
        { allow: [], block: [] },
        await mcp.serverFingerprints()
      );
    const shared = await shareAll();
    const remotePolicy = {
      authority: "remote",
      checkedAt: Date.now(),
      trust: { account: "account-a", revision: shared.revision },
      mcpServers: [ids.twin, ids.keyed],
    };
    const localPolicy = { authority: "local", checkedAt: Date.now() };
    const reach = async (policy) =>
      (await mcp.listServers(policy)).servers
        .map((s) => s.name)
        .filter((name) => name === "twin" || name === "keyed")
        .toSorted();
    assert.deepEqual(await reach(remotePolicy), ["keyed", "twin"]);
    await writeBoth({ twin, keyed: keyed("a") }, {});
    assert.deepEqual(
      await reach(remotePolicy),
      ["keyed", "twin"],
      "removing an identical copy keeps shared access"
    );
    for (const [cursor, why] of [
      [{ twin: { ...twin, headers: { Authorization: "u" } } }, "HTTP account"],
      [{ twin: { ...twin, url: `${twin.url}?tenant=other` } }, "query"],
    ]) {
      await writeBoth({ ...cursor, keyed: keyed("a") }, {});
      const row = (await mcp.inventory()).find((r) => r.name === "twin");
      assert.equal(row.id, ids.twin, "the ID stays");
      assert.deepEqual(await reach(remotePolicy), ["keyed"], why);
      assert.ok((await reach(localPolicy)).includes("twin"), why);
    }
    await writeBoth({ twin, keyed: keyed("other-account") }, {});
    assert.deepEqual(
      await reach(remotePolicy),
      ["twin"],
      "a stdio server whose credentials changed"
    );
    assert.deepEqual(await reach(localPolicy), ["keyed", "twin"]);
    await assert.rejects(
      mcp.listTools(ids.keyed, remotePolicy),
      /mcp_server_not_found/
    );
    const again = await shareAll();
    const reshared = {
      ...remotePolicy,
      trust: { account: "account-a", revision: again.revision },
    };
    assert.deepEqual(
      await reach(reshared),
      ["keyed", "twin"],
      "sharing again at the machine restores it"
    );

    // A token the definition reads from the environment is part of who it
    // signs in as: a new value, or none, needs sharing again here.
    const envTwin = { url: twin.url, bearer_token_env_var: "TWIN_TOKEN" };
    vi.stubEnv("TWIN_TOKEN", "account-one");
    await writeBoth({ twin: envTwin, keyed: keyed("a") }, {});
    const envShared = {
      ...remotePolicy,
      trust: { account: "account-a", revision: (await shareAll()).revision },
    };
    assert.deepEqual(await reach(envShared), ["keyed", "twin"]);
    vi.stubEnv("TWIN_TOKEN", "account-two");
    assert.deepEqual(await reach(envShared), ["keyed"], "a replaced token");
    assert.ok((await reach(localPolicy)).includes("twin"));
    vi.stubEnv("TWIN_TOKEN", undefined);
    assert.deepEqual(await reach(envShared), ["keyed"], "an unset token");
    assert.equal(
      (await mcp.inventory()).find((r) => r.name === "twin").state,
      "ready",
      "inventory still reads without the token"
    );
    vi.stubEnv("TWIN_TOKEN", "account-one");
    assert.deepEqual(await reach(envShared), ["keyed", "twin"]);
  } finally {
    await mcp.closeMcpClients();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
