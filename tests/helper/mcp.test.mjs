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
