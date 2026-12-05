import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";
import { WebSocket, WebSocketServer } from "ws";

import { bundleTest, virtualEntry } from "../support/rolldown.mjs";

test("health", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-health-"));
  try {
    const output = await bundleTest(
      {
        ...virtualEntry(
          'export * from "./src/helper/health.ts"; export * from "./src/helper/shutdown.ts";',
          process.cwd()
        ),
        platform: "node",
        external: (id) =>
          !id.startsWith(".") && !id.startsWith("/") && !id.startsWith("node:"),
      },
      {
        format: "es",
        codeSplitting: false,
      },
      false
    );
    // Resolve ws from the repository, not the temporary output directory.
    const source = output.output[0].code.replace(
      'from "ws"',
      `from ${JSON.stringify(new URL("../../node_modules/ws/wrapper.mjs", import.meta.url).href)}`
    );
    const path = join(directory, "health.mjs");
    await writeFile(path, source);
    const {
      watchConnection,
      holdConnection,
      closeConnection,
      openConnection,
      waitForOpen,
    } = await import("../../src/helper/health.ts");
    for (const autoPong of [true, false]) {
      const server = new WebSocketServer({
        host: "127.0.0.1",
        port: 0,
        autoPong,
      });
      await once(server, "listening");
      const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
      await once(socket, "open");
      const cleanup = watchConnection(socket, 30, 100);
      if (autoPong) {
        let pongs = 0;
        await new Promise((resolve, reject) => {
          const onPong = () => {
            if (++pongs >= 2) {
              socket.off("pong", onPong);
              socket.off("close", onClose);
              resolve();
            }
          };
          const onClose = () => {
            socket.off("pong", onPong);
            reject(new Error("connection closed before receiving pongs"));
          };
          socket.on("pong", onPong);
          socket.once("close", onClose);
        });
        assert.equal(
          socket.readyState,
          WebSocket.OPEN,
          "normal protocol pongs keep the connection alive"
        );
        cleanup();
        socket.close();
        await once(socket, "close");
      } else {
        await once(socket, "close", { signal: AbortSignal.timeout(2000) });
        cleanup();
        assert.equal(socket.readyState, WebSocket.CLOSED);
      }
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise((resolve) => {
        server.close(resolve);
      });
    }
    const cleanServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(cleanServer, "listening");
    const accepted = once(cleanServer, "connection");
    const cleanSocket = new WebSocket(
      `ws://127.0.0.1:${cleanServer.address().port}`
    );
    const [peer] = await accepted;
    await once(cleanSocket, "open");
    const peerClosed = once(peer, "close");
    await closeConnection(cleanSocket);
    assert.equal(
      (await peerClosed)[0],
      1001,
      "intentional shutdown sends going away to the broker"
    );
    await new Promise((resolve) => cleanServer.close(resolve));
    for (const code of [4001, 1011]) {
      const policyServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(policyServer, "listening");
      const acceptedPolicy = once(policyServer, "connection");
      const policySocket = new WebSocket(
        `ws://127.0.0.1:${policyServer.address().port}`
      );
      const [policyPeer] = await acceptedPolicy;
      await once(policySocket, "open");
      const heldPolicy = holdConnection(
        policySocket,
        Promise.resolve(),
        () => {}
      );
      const policyClosed = once(policySocket, "close");
      policyPeer.close(code, code === 4001 ? "replaced" : "policy_changed");
      await heldPolicy;
      assert.equal(
        (await policyClosed)[0],
        code,
        "replacement and policy closes end the hold normally"
      );
      await new Promise((resolve) => policyServer.close(resolve));
    }
    const signalServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(signalServer, "listening");
    const signalAccepted = once(signalServer, "connection");
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { WebSocket } from ${JSON.stringify(new URL("../../node_modules/ws/wrapper.mjs", import.meta.url).href)};
    import { setShutdownConnection, stopHelper } from ${JSON.stringify(path)};
    const socket = new WebSocket("ws://127.0.0.1:${signalServer.address().port}");
    setShutdownConnection(socket);
    process.once("SIGTERM", () => stopHelper(143));
    socket.once("open", () => console.log("ready"));
  `,
      ],
      {
        env: { ...process.env, HITHER_STATE_DIR: directory },
        stdio: ["ignore", "pipe", "inherit"],
      }
    );
    const exited = once(child, "exit");
    const announced = once(child.stdout, "data");
    const [signalPeer] = await signalAccepted;
    const signalClosed = once(signalPeer, "close");
    await announced;
    child.kill("SIGTERM");
    assert.equal(
      (await signalClosed)[0],
      1001,
      "service stop completes a clean going-away handshake before process exit"
    );
    assert.equal(
      (await exited)[0],
      143,
      "service stop preserves the signal exit status"
    );
    await new Promise((resolve) => signalServer.close(resolve));
    // A close during reconnect reconciliation must end the hold, not hang it.
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    await once(socket, "open");
    let finishReconcile;
    const ready = new Promise((resolve) => (finishReconcile = resolve));
    let connected = false;
    const held = holdConnection(socket, ready, () => (connected = true));
    for (const client of server.clients) {
      client.terminate();
    }
    await once(socket, "close");
    finishReconcile();
    await Promise.race([
      held,
      once(AbortSignal.timeout(2000), "abort").then(() => {
        throw new Error("hold missed an early close");
      }),
    ]);
    assert.equal(connected, false, "a closed socket never reports connected");
    await new Promise((resolve) => {
      server.close(resolve);
    });
    // A peer that accepts TCP but never answers the upgrade, as when the reply
    // is lost while the Mac sleeps, must fail the attempt so the helper retries.
    const silent = createServer(() => {});
    silent.listen(0, "127.0.0.1");
    await once(silent, "listening");
    const stalled = openConnection(
      `ws://127.0.0.1:${silent.address().port}`,
      {},
      200
    );
    const handshake = await Promise.race([
      waitForOpen(stalled)
        .then(() => "opened")
        .catch(() => "failed"),
      once(AbortSignal.timeout(3000), "abort").then(() => "hung"),
    ]);
    assert.equal(
      handshake,
      "failed",
      "an unanswered upgrade fails within the handshake deadline"
    );
    stalled.terminate();
    silent.close();
    // A socket that stops answering pings during reconciliation must close,
    // not hold the helper on a reconcile that never finishes.
    const mute = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      autoPong: false,
    });
    await once(mute, "listening");
    const reconciling = new WebSocket(`ws://127.0.0.1:${mute.address().port}`);
    await once(reconciling, "open");
    const stuckHold = holdConnection(
      reconciling,
      new Promise(() => {}),
      () => {},
      {
        heartbeatMs: 30,
        pongTimeoutMs: 100,
      }
    );
    const endedDuringReconcile = await Promise.race([
      stuckHold.then(() => true),
      once(AbortSignal.timeout(2000), "abort").then(() => false),
    ]);
    assert.equal(
      endedDuringReconcile,
      true,
      "a dead socket ends the hold while reconciliation is still pending"
    );
    for (const client of mute.clients) {
      client.terminate();
    }
    await new Promise((resolve) => mute.close(resolve));
    console.log(
      "PASS: protocol pong and stale deadlines; clean shutdown and SIGTERM; replacement/policy closes; reconciliation close race; unanswered upgrade times out; dead socket during reconciliation"
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
