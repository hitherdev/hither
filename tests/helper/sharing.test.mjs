import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, test } from "vite-plus/test";

const stateDir = await mkdtemp(join(tmpdir(), "hither-sharing-"));
process.env.HITHER_STATE_DIR = stateDir;
const { approvals, recordSharing } =
  await import("../../src/helper/approvals.ts");
const { saveSharing, stopSharing } =
  await import("../../src/helper/sharing.ts");
afterAll(async () => await rm(stateDir, { recursive: true, force: true }));

const config = { url: "https://worker.test", token: "t", name: "m" };
const limit = {
  read: "all",
  write: "off",
  terminal: "off",
  browser: false,
  desktop: false,
  mcp: false,
};
const choice = (permissions) => ({
  permissions,
  mcpServers: [],
  folders: { allow: [], block: [] },
  fingerprints: {},
});

// A Stop saved while offline must reach the Worker before sharing starts
// again; otherwise the Worker narrows the grants it should have ended and
// moves them to the new revision, which this helper then trusts.
test("an offline Stop reaches the Worker before sharing starts again", async () => {
  const sent = [];
  let online = true;
  globalThis.fetch = async (_url, init) => {
    if (!online) {
      throw new TypeError("fetch failed");
    }
    sent.push(JSON.parse(init.body));
    return Response.json({ ok: true });
  };
  await recordSharing("acct", limit, [], { allow: [], block: [] });

  online = false;
  await assert.rejects(stopSharing(config), /fetch failed/);
  assert.equal((await approvals()).sharing.permissions, null);

  online = true;
  await saveSharing(config, "acct", choice(limit));
  assert.deepEqual(
    sent.map((s) => s.permissions),
    [null, limit],
    "the Worker hears the Stop first"
  );
  assert.ok(sent[0].revision < sent[1].revision);

  // Stop again while the Worker may have missed it: it is resent, not skipped.
  sent.length = 0;
  online = false;
  await assert.rejects(stopSharing(config));
  online = true;
  assert.equal(await stopSharing(config), false);
  assert.deepEqual(
    sent.map((s) => s.permissions),
    [null]
  );
});
