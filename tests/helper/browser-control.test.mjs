import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vite-plus/test";

// Control of the agent browser is a boundary between agents and the person:
// the races here (startup, Take over mid-call, revocation) are what an
// end-to-end run can't hit on purpose. The backend is a recorded stand-in.
test("agent browser control: exclusive, taken over, released and never stale", async () => {
  const state = await mkdtemp(join(tmpdir(), "hither-browser-control-"));
  vi.stubEnv("HITHER_STATE_DIR", state);
  vi.stubEnv("DISPLAY", ":fixture");
  vi.stubEnv("HITHER_BROWSER_HEADLESS", "");
  vi.resetModules();
  const load = async () => ({
    operations: await import("../../src/helper/operations.ts"),
    browser: await import("../../src/helper/browser/browser.ts"),
    control: await import("../../src/helper/browser/control.ts"),
    profiles: await import("../../src/helper/browser/profiles.ts"),
  });
  let { operations, browser, control, profiles } = await load();
  const sent = [];
  let gate;
  const backend = () => {
    browser.BrowserMcp.prototype.call = async function call(name, args, admit) {
      if (gate?.wait) {
        gate.arrive();
        await gate.wait;
      }
      admit?.();
      sent.push(name);
      if (gate?.after) {
        gate.arrive();
        await gate.after;
      }
      if (name === "list_pages") {
        return {
          content: [
            {
              type: "text",
              text: "## Pages\n1: about:blank\n2: https://example.test/ [selected]",
            },
          ],
        };
      }
      return { content: [{ type: "text", text: `${name} ok` }] };
    };
  };
  backend();
  /** Holds the backend before (`wait`) or after (`after`) dispatch. */
  const hold = (kind) => {
    let release;
    let arrive;
    const reached = new Promise((resolve) => (arrive = resolve));
    gate = { [kind]: new Promise((resolve) => (release = resolve)), arrive };
    return { release, reached };
  };
  const policy = (authority, checkedAt = Date.now()) => ({
    authority,
    checkedAt,
    permissions: {
      read: "off",
      write: "off",
      terminal: "off",
      browser: true,
      mcp: false,
      desktop: false,
    },
    allow: [],
    block: [],
  });
  const call = async (authority, name, args, checkedAt) => {
    const reply = await operations.operate(
      {
        id: crypto.randomUUID(),
        operation: "browser.call",
        args: { name, arguments: args ?? {} },
        policy: policy(authority, checkedAt),
      },
      {}
    );
    return reply.ok ? reply.result : new Error(reply.error);
  };
  const code = (result) =>
    result instanceof Error ? result.message.split(":")[0] : "ok";
  try {
    const menu = async () => {
      const { browserMenu } = await import("../../src/helper/browser/tray.ts");
      return (await browserMenu(undefined, false)).items;
    };
    control.takeOverBrowser("other-profile");
    assert.equal(
      (await menu()).some((item) =>
        item.title.includes("Browser automation paused")
      ),
      false,
      "a hold on another profile must not claim this profile is paused"
    );
    assert.ok((await menu()).some((item) => item.id === "browser:return"));
    control.returnBrowser();
    assert.ok((await menu()).some((item) => item.id === "browser:signin"));
    // One agent at a time; a busy refusal sends nothing.
    assert.equal(code(await call("a", "take_snapshot")), "ok");
    assert.equal(code(await call("a", "click", { uid: "1_2" })), "ok");
    assert.ok((await menu()).some((item) => item.id === "browser:takeover"));
    const before = sent.length;
    assert.equal(code(await call("b", "take_snapshot")), "browser_busy");
    assert.equal(sent.length, before, "a busy refusal reaches no browser");
    assert.equal(
      code(await call("b", "tools/list")),
      "ok",
      "listing tools reads no page and takes no control"
    );

    // Release hands over at once; the next agent's refs start empty.
    assert.deepEqual(await call("a", "browser/release"), { released: true });
    assert.equal(
      code(await call("b", "click", { uid: "1_2" })),
      "browser_snapshot_required"
    );
    assert.equal(code(await call("b", "take_snapshot")), "ok");
    assert.equal(
      code(
        await call("b", "fill_form", { elements: [{ uid: "2_1", value: "x" }] })
      ),
      "ok"
    );
    assert.equal(
      code(
        await call("b", "navigate_page", {
          type: "url",
          url: "https://example.test/",
        })
      ),
      "ok"
    );
    assert.equal(
      code(await call("b", "click", { uid: "2_1" })),
      "browser_snapshot_required",
      "navigation invalidates refs"
    );

    // An idle agent yields after two minutes.
    const now = Date.now;
    try {
      Date.now = () => now() + 3 * 60_000;
      assert.equal(code(await call("c", "take_snapshot")), "ok");
    } finally {
      Date.now = now;
    }
    assert.equal(code(await call("b", "take_snapshot")), "browser_busy");

    // Take over: agents get a clear refusal, it survives a restart, and
    // Return control requires a fresh snapshot.
    sent.length = 0;
    await browser.openAgentBrowser(true);
    assert.deepEqual(
      sent,
      ["list_pages", "select_page"],
      "opening brings the agent's selected page forward"
    );
    assert.equal(code(await call("c", "take_snapshot")), "browser_taken_over");
    assert.equal((await browser.agentBrowserStatus()).heldByPerson, true);
    assert.ok(existsSync(join(state, "browser-held")));
    vi.resetModules();
    ({ operations, browser, control, profiles } = await load());
    backend();
    assert.equal(
      code(await call("c", "take_snapshot")),
      "browser_taken_over",
      "a restart keeps the browser the person's"
    );
    browser.returnAgentBrowser();
    assert.equal(existsSync(join(state, "browser-held")), false);
    assert.equal(
      code(await call("c", "click", { uid: "3_1" })),
      "browser_snapshot_required"
    );
    assert.equal(code(await call("c", "take_snapshot")), "ok");

    // Take over while the browser starts: the waiting call never reaches it.
    let held = hold("wait");
    sent.length = 0;
    const starting = call("c", "click", { uid: "4_1" });
    await held.reached;
    control.takeOverBrowser("blank");
    held.release();
    assert.equal(code(await starting), "browser_taken_over");
    assert.deepEqual(sent, [], "nothing was sent after Take over");
    gate = undefined;
    browser.returnAgentBrowser();

    // Take over during a call: its result is reported as unknown.
    assert.equal(code(await call("c", "take_snapshot")), "ok");
    held = hold("after");
    const running = call("c", "click", { uid: "5_1" });
    await held.reached;
    control.takeOverBrowser("blank");
    held.release();
    assert.equal(code(await running), "browser_control_lost");
    gate = undefined;
    browser.returnAgentBrowser();

    // Revocation releases at once, including during startup, and refuses
    // calls checked before it.
    assert.equal(code(await call("c", "take_snapshot")), "ok");
    held = hold("wait");
    sent.length = 0;
    const checked = Date.now() - 1;
    const revoked = call("c", "take_snapshot", {}, checked);
    await held.reached;
    control.revokeBrowser("c");
    held.release();
    assert.equal(code(await revoked), "browser_stopped");
    assert.deepEqual(sent, []);
    gate = undefined;
    assert.equal(
      code(await call("c", "take_snapshot", {}, checked)),
      "connection_policy_changed"
    );
    assert.equal(
      code(await call("d", "take_snapshot")),
      "ok",
      "the next agent may start"
    );
    control.reconcileBrowser([]);
    assert.deepEqual(control.browserUsers(), []);

    // The person's choice: a chosen copy that disappears fails, never
    // falling back to the blank browser.
    const id = crypto.randomUUID();
    await mkdir(join(state, "browser-profiles", id), { recursive: true });
    await writeFile(
      join(state, "browser-profiles", id, "profile.json"),
      JSON.stringify({
        id,
        name: "Chrome · Work",
        source: "chrome",
        importedAt: new Date().toISOString(),
        executable: "/usr/bin/chromium",
      })
    );
    await profiles.selectProfile(id);
    assert.equal((await browser.agentBrowserStatus()).selected.id, id);
    await rm(join(state, "browser-profiles", id), { recursive: true });
    sent.length = 0;
    assert.equal(
      code(await call("d", "take_snapshot")),
      "browser_profile_missing"
    );
    assert.deepEqual(sent, [], "no other profile was used");
    assert.equal((await browser.agentBrowserStatus()).missing, true);
    await profiles.selectProfile("blank");
    assert.equal(code(await call("d", "take_snapshot")), "ok");
  } finally {
    vi.unstubAllEnvs();
    await rm(state, { recursive: true, force: true });
  }
});
