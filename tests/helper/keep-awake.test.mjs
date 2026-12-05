import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { test } from "vite-plus/test";

import { keepAwake } from "../../src/helper/keep-awake.ts";

/** Stands in for the OS inhibitor, counting starts and kills. */
function fakeInhibitor() {
  const children = [];
  const inhibitor = (reason) => {
    const child = Object.assign(new EventEmitter(), {
      reason,
      kills: 0,
      kill: () => {
        child.kills++;
        return true;
      },
      unref: () => {},
    });
    children.push(child);
    return child;
  };
  return { children, inhibitor };
}

test("holders share one inhibitor and the last release stops it", () => {
  const { children, inhibitor } = fakeInhibitor();
  const hold = keepAwake(inhibitor);
  const exitListeners = process.listenerCount("exit");
  const first = hold("first");
  const second = hold("second");
  assert.equal(children.length, 1, "two holders start one inhibitor");
  assert.equal(children[0].reason, "first");
  assert.equal(process.listenerCount("exit"), exitListeners + 1);
  first();
  first();
  assert.equal(children[0].kills, 0, "a repeated release counts once");
  second();
  second();
  assert.equal(children[0].kills, 1);
  assert.equal(process.listenerCount("exit"), exitListeners);
  hold("again")();
  assert.equal(children.length, 2, "the next first holder starts a new one");
  assert.equal(children[1].kills, 1);
});

test("an inhibitor that fails or exits leaves holding a quiet no-op", () => {
  const { children, inhibitor } = fakeInhibitor();
  const exitListeners = process.listenerCount("exit");
  const hold = keepAwake(inhibitor);
  const missing = hold("no binary");
  children[0].emit("error", new Error("spawn caffeinate ENOENT"));
  assert.equal(process.listenerCount("exit"), exitListeners);
  missing();
  assert.equal(children[0].kills, 0, "a failed inhibitor is never killed");

  const headless = hold("no logind");
  children[1].emit("exit", 1, null);
  headless();
  assert.equal(children[1].kills, 0, "an exited inhibitor is never killed");

  const throwing = keepAwake(() => {
    throw new Error("spawn EAGAIN");
  });
  throwing("busy")();
  const unsupported = keepAwake(() => {});
  unsupported("windows")();
  assert.equal(process.listenerCount("exit"), exitListeners);
});
