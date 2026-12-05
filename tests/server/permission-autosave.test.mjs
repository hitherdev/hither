// The setup page autosaves permissions. A slow reply must never replace a
// newer edit on screen, and saves must not overlap, because the server refuses
// a save whose starting permissions changed underneath it.
import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { Autosave } from "../../web/lib/permission-autosave.ts";

test("permission autosave", async () => {
  const harness = () => {
    const requests = [];
    const shown = [];
    let active = 0;
    let overlapped = false;
    const autosave = new Autosave(
      "initial",
      async (value) => {
        active++;
        overlapped ||= active > 1;
        return new Promise((resolve, reject) => {
          requests.push({
            value,
            resolve: (saved) => {
              active--;
              resolve(saved);
            },
            reject: (error) => {
              active--;
              reject(error);
            },
          });
        });
      },
      (value, status) => shown.push({ value, status }),
      0
    );
    // Runs after the autosave's own zero-delay timer and every pending
    // microtask, so each step is ordered by events rather than elapsed time.
    const settled = async () =>
      // oxlint-disable-next-line hither/no-real-time-wait-in-tests -- Autosave uses a 0ms macrotask timer; flush one timer turn.
      await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      autosave,
      requests,
      settled,
      last: () => shown.at(-1),
      overlapped: () => overlapped,
    };
  };

  // Edit B while save A is in flight; A answers late.
  {
    const t = harness();
    t.autosave.change("A");
    await t.settled();
    assert.equal(t.requests.length, 1);
    t.autosave.change("B");
    await t.settled();
    assert.equal(t.requests.length, 1, "B waits for A to finish");
    t.requests[0].resolve("A-saved");
    await t.settled();
    assert.deepEqual(
      t.last(),
      { value: "B", status: { state: "saving" } },
      "A's late reply never replaces B on screen"
    );
    assert.equal(t.requests.length, 2);
    assert.equal(t.requests[1].value, "B", "B is saved next");
    t.requests[1].resolve("B-saved");
    await t.settled();
    assert.deepEqual(t.last(), {
      value: "B-saved",
      status: { state: "saved" },
    });
    assert.equal(t.overlapped(), false, "only one save is in flight");
  }

  // Several edits during one slow save collapse into one follow-up save.
  {
    const t = harness();
    t.autosave.change("A");
    await t.settled();
    t.autosave.change("B");
    await t.settled();
    t.autosave.change("C");
    await t.settled();
    t.requests[0].resolve("A-saved");
    await t.settled();
    assert.deepEqual(
      t.requests.map((request) => request.value),
      ["A", "C"]
    );
    t.requests[1].resolve("C-saved");
    await t.settled();
    assert.equal(t.last().value, "C-saved");
  }

  // A failure keeps the person's choice, reports the error, and the next edit saves.
  {
    const t = harness();
    const refused = new Error("connection changed");
    t.autosave.change("A");
    await t.settled();
    t.requests[0].reject(refused);
    await t.settled();
    assert.deepEqual(t.last(), {
      value: "A",
      status: { state: "error", error: refused },
    });
    t.autosave.change("B");
    await t.settled();
    t.requests[1].resolve("B-saved");
    await t.settled();
    assert.equal(t.last().status.state, "saved");
  }

  // A failed stale save doesn't flag an error over a newer edit.
  {
    const t = harness();
    t.autosave.change("A");
    await t.settled();
    t.autosave.change("B");
    t.requests[0].reject(new Error("stale"));
    await t.settled();
    assert.deepEqual(t.last(), { value: "B", status: { state: "saving" } });
    assert.equal(t.requests[1].value, "B");
  }

  // Cancel drops queued edits and suppresses late callbacks.
  {
    const t = harness();
    t.autosave.change("A");
    await t.settled();
    t.autosave.change("B");
    const beforeCancel = t.last();
    t.autosave.cancel();
    t.requests[0].resolve("A-saved");
    await t.settled();
    assert.equal(t.requests.length, 1, "cancel drops queued follow-up save");
    assert.deepEqual(
      t.last(),
      beforeCancel,
      "cancel suppresses late UI update"
    );
  }
});
