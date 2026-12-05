import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { PrivacyWatcher } from "../../src/helper/privacy-watch.ts";

function watchClock(start = 50_000) {
  let now = start;
  let nextId = 1;
  let onSchedule;
  const timers = new Map();
  return {
    delays: [],
    get pending() {
      return timers.size;
    },
    /** Resolve when the watcher schedules its next probe. */
    async scheduled() {
      return await new Promise((resolve) => {
        onSchedule = resolve;
      });
    },
    fire() {
      const [id, timer] = [...timers.entries()][0];
      timers.delete(id);
      now += timer.ms;
      timer.callback();
    },
    get clock() {
      return {
        now: () => now,
        setTimeout: (callback, ms) => {
          const id = nextId++;
          timers.set(id, { callback, ms });
          this.delays.push(ms);
          onSchedule?.();
          return id;
        },
        clearTimeout: (id) => {
          timers.delete(id);
        },
      };
    },
  };
}

function macRows(accessibility, screenRecording) {
  return [
    {
      permission: "accessibility",
      title: "Accessibility",
      state: accessibility,
      settingsUrl: "x-apple.systempreferences:Privacy_Accessibility",
    },
    {
      permission: "screen_recording",
      title: "Screen Recording",
      state: screenRecording,
      settingsUrl: "x-apple.systempreferences:Privacy_ScreenCapture",
    },
  ];
}

test("PrivacyWatcher detects a live macOS grant once and stops", async () => {
  const fake = watchClock();
  let state = macRows("denied", "denied");
  const changes = [];
  const granted = [];

  const watcher = new PrivacyWatcher({
    readStatus: async () => state,
    clock: fake.clock,
    onChange: (_rows, transitions) => changes.push(transitions),
    onGranted: (row) => granted.push(row.permission),
  });

  watcher.seed(state);
  watcher.watch("accessibility");
  assert.equal(watcher.active, true);

  await watcher.checkNow();
  assert.equal(changes.length, 0);
  assert.equal(granted.length, 0);
  assert.equal(watcher.active, true);

  state = macRows("granted", "denied");
  await watcher.checkNow();
  assert.deepEqual(changes, [
    [
      {
        permission: "accessibility",
        title: "Accessibility",
        from: "denied",
        to: "granted",
      },
    ],
  ]);
  assert.deepEqual(granted, ["accessibility"]);
  assert.equal(watcher.active, false);
  assert.equal(fake.pending, 0);
});

test("PrivacyWatcher backs off between probes and stops at its deadline", async () => {
  const fake = watchClock();
  let probes = 0;
  const watcher = new PrivacyWatcher({
    readStatus: async () => {
      probes++;
      return macRows("denied", "denied");
    },
    delaysMs: [3000, 5000, 10_000],
    maxDurationMs: 30_000,
    clock: fake.clock,
  });

  watcher.watch("screen_recording");
  for (let step = 0; step < 4; step++) {
    const next = fake.scheduled();
    fake.fire();
    await next;
  }
  fake.fire();
  await watcher.checkNow();
  assert.deepEqual(fake.delays, [3000, 5000, 10_000, 10_000, 2000]);
  assert.equal(probes, 5);
  assert.equal(watcher.active, false);
  assert.equal(fake.pending, 0);
});

test("PrivacyWatcher coalesces concurrent checks", async () => {
  const fake = watchClock();
  let calls = 0;
  let release;
  const watcher = new PrivacyWatcher({
    readStatus: async () => {
      calls++;
      await new Promise((resolve) => {
        release = resolve;
      });
      return macRows("denied", "denied");
    },
    clock: fake.clock,
  });

  watcher.watch("screen_recording");
  const first = watcher.checkNow();
  const second = watcher.checkNow();
  assert.equal(calls, 1, "concurrent checks share one probe");
  release();
  await Promise.all([first, second]);
  watcher.stop();
  assert.equal(fake.pending, 0);
});

test("PrivacyWatcher never polls Full Disk Access", () => {
  const fake = watchClock();
  const watcher = new PrivacyWatcher({
    readStatus: async () => [],
    clock: fake.clock,
  });
  watcher.watch("full_disk_access");
  assert.equal(watcher.active, false);
  assert.equal(fake.pending, 0);
});
