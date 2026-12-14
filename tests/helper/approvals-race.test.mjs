import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { test } from "vite-plus/test";

const run = promisify(execFile);
const approvals = new URL("../../src/helper/approvals.ts", import.meta.url)
  .pathname;

// `hither pair` and `hither sharing` write the approval record from their own
// process while the helper runs; neither may lose the other's change.
test("approval writes from two processes are all kept", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "hither-approvals-"));
  const writer = (name) => `
    const { recordGrant } = await import(${JSON.stringify(approvals)});
    for (let i = 0; i < 25; i++) {
      await recordGrant("${name}-" + i, {
        agentName: "${name}",
        permissions: { read: "all", write: "off", terminal: "off", browser: false, desktop: false, mcp: false },
        folders: { allow: [], block: [] },
        expiresAt: null,
        mcpServers: null,
      });
    }`;
  try {
    const env = { ...process.env, HITHER_STATE_DIR: stateDir };
    await Promise.all(
      ["a", "b"].map(async (name) =>
        run("bun", ["-e", writer(name)], { env, timeout: 60_000 })
      )
    );
    const record = JSON.parse(
      await readFile(join(stateDir, "approvals.json"), "utf-8")
    );
    assert.equal(Object.keys(record.grants).length, 50);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
