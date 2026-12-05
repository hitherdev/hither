import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vite-plus/test";
import { WebSocket, WebSocketServer } from "ws";

import { probeConnection } from "../../src/helper/health.ts";
import {
  ReconnectController,
  networkFingerprint,
} from "../../src/helper/wake-recovery.ts";

function fakeClock(start = 10_000) {
  let current = start;
  let nextId = 1;
  const timers = new Map();
  const intervals = new Map();
  return {
    get nowMs() {
      return current;
    },
    advance(ms) {
      current += ms;
    },
    clock: {
      now: () => current,
      setTimeout: (callback, ms) => {
        const id = nextId++;
        timers.set(id, { callback, at: current + ms });
        return id;
      },
      clearTimeout: (id) => {
        timers.delete(id);
      },
      setInterval: (callback, ms) => {
        const id = nextId++;
        intervals.set(id, { callback, ms });
        return id;
      },
      clearInterval: (id) => {
        intervals.delete(id);
      },
    },
    timers,
    intervals,
  };
}

test("wake clock jump resets backoff and wakes a sleeping reconnect immediately", async () => {
  const fake = fakeClock(100_000);
  const interfaces = {
    en0: [{ address: "192.168.1.10", family: "IPv4", internal: false }],
  };
  const controller = new ReconnectController({
    clock: fake.clock,
    readInterfaces: () => interfaces,
    tickMs: 5000,
    driftThresholdMs: 10_000,
    debounceMs: 1000,
    random: () => 0.5,
  });

  // Simulate several disconnects to build up backoff.
  controller.recordDisconnect(0);
  controller.recordDisconnect(0);
  const delay = controller.recordDisconnect(0);
  assert.equal(controller.retries, 3);
  assert.ok(delay > 1000);

  const waiting = controller.waitForBackoff(delay);
  assert.equal(fake.timers.size, 1);

  // Normal 5s tick does not trigger wake.
  fake.advance(5000);
  assert.equal(controller.pollOnce(), null);
  assert.equal(fake.timers.size, 1);

  // System slept for 60 seconds: clock jump triggers immediate wake.
  fake.advance(60_000);
  assert.equal(controller.pollOnce(), "wake");
  const outcome = await waiting;
  assert.deepEqual(outcome, { woken: true, reason: "wake" });
  assert.equal(controller.retries, 0);
  assert.equal(fake.timers.size, 0);
});

test("network interface change wakes backoff and ignores offline drops or bursts", async () => {
  const fake = fakeClock(200_000);
  let interfaces = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  };
  assert.equal(networkFingerprint(interfaces), "");

  const controller = new ReconnectController({
    clock: fake.clock,
    readInterfaces: () => interfaces,
    tickMs: 5000,
    driftThresholdMs: 10_000,
    debounceMs: 1000,
    random: () => 0,
  });

  const delay = controller.recordDisconnect(0);
  const waiting = controller.waitForBackoff(delay);

  // Still offline -> no trigger.
  fake.advance(5000);
  assert.equal(controller.pollOnce(), null);

  // Wi-Fi comes up -> immediate recovery trigger.
  interfaces = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    wlan0: [{ address: "10.0.0.42", family: "IPv4", internal: false }],
  };
  fake.advance(5000);
  assert.equal(controller.pollOnce(), "network_change");
  assert.deepEqual(await waiting, { woken: true, reason: "network_change" });
  assert.equal(controller.retries, 1, "a network change keeps the backoff");

  // Burst within debounce window is coalesced.
  interfaces = {
    wlan0: [{ address: "10.0.0.99", family: "IPv4", internal: false }],
  };
  fake.advance(200);
  assert.equal(controller.pollOnce(), null);

  // Dropping to offline (no non-internal interface) does not fire recovery.
  interfaces = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  };
  fake.advance(5000);
  assert.equal(controller.pollOnce(), null);
});

test("wake trigger during active connection resets next delay only when stale", () => {
  const fake = fakeClock(300_000);
  const activeReasons = [];
  const controller = new ReconnectController({
    clock: fake.clock,
    readInterfaces: () => ({}),
    debounceMs: 1000,
    random: () => 0,
    onActiveTrigger: (reason) => activeReasons.push(reason),
  });

  // Trigger while connected, then socket answers pong -> markHealthy clears fast reconnect.
  assert.equal(controller.trigger("wake"), true);
  assert.deepEqual(activeReasons, ["wake"]);
  controller.markHealthy();
  const normalDelay = controller.recordDisconnect(fake.nowMs);
  assert.ok(normalDelay >= 500, "healthy socket keeps normal backoff later");

  // Trigger while connected and socket dies without pong -> instant 0ms retry.
  fake.advance(2000);
  assert.equal(controller.trigger("network_change"), true);
  assert.equal(controller.recordDisconnect(fake.nowMs), 0);
  assert.equal(controller.retries, 1, "network churn never resets backoff");
});

test("triggers during a WebSocket handshake do not force a later instant retry", () => {
  const fake = fakeClock(400_000);
  let connected = false;
  const activeReasons = [];
  const controller = new ReconnectController({
    clock: fake.clock,
    readInterfaces: () => ({}),
    debounceMs: 0,
    random: () => 0,
    isConnected: () => connected,
    onActiveTrigger: (reason) => activeReasons.push(reason),
  });
  controller.beginAttempt();
  assert.equal(controller.trigger("wake"), false);
  assert.deepEqual(activeReasons, []);
  assert.ok(controller.recordDisconnect(0) >= 500);

  connected = true;
  assert.equal(controller.trigger("wake"), true);
  assert.equal(controller.recordDisconnect(0), 0);
  assert.equal(controller.retries, 0);
});

test("network fingerprint ignores link-local and virtual interfaces", () => {
  const base = {
    en0: [{ address: "192.168.1.10", family: "IPv4", internal: false }],
  };
  const churned = {
    ...base,
    en1: [
      { address: "fe80::1c2b:3aff:fe4d:5e6f", family: "IPv6", internal: false },
    ],
    awdl0: [{ address: "fe80::aa", family: "IPv6", internal: false }],
    llw0: [{ address: "fe80::bb", family: "IPv6", internal: false }],
    veth1a2b: [{ address: "169.254.3.4", family: "IPv4", internal: false }],
    docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
    "br-5f6e": [{ address: "172.18.0.1", family: "IPv4", internal: false }],
  };
  assert.equal(networkFingerprint(churned), networkFingerprint(base));
});

test("probeConnection keeps healthy sockets open and terminates mute sockets", async () => {
  for (const autoPong of [true, false]) {
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      autoPong,
    });
    await once(server, "listening");
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    await once(socket, "open");
    try {
      if (autoPong) {
        const healthy = new Promise((resolve) => {
          probeConnection(socket, 200, () => resolve(true));
        });
        assert.equal(await healthy, true);
        assert.equal(socket.readyState, WebSocket.OPEN);
        socket.close();
        await once(socket, "close");
      } else {
        let markedHealthy = false;
        const closed = once(socket, "close", {
          signal: AbortSignal.timeout(2000),
        });
        probeConnection(socket, 80, () => {
          markedHealthy = true;
        });
        await closed;
        assert.equal(markedHealthy, false);
        assert.equal(socket.readyState, WebSocket.CLOSED);
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise((resolve) => server.close(resolve));
    }
  }
});
