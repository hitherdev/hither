import { WebSocket } from "ws";
import { z } from "zod";

import { extensionNotice } from "../shared/extensions";
import {
  helperProtocolVersion,
  sessionPoliciesSchema,
} from "../shared/protocol";
import type {
  HelperCall as Call,
  OperationReply as Result,
  OperationProgress,
} from "../shared/protocol";
import { api } from "./api";
import {
  browserUsers,
  reconcileBrowser,
  revokeBrowser,
} from "./browser/control";
import {
  confirmDelivery,
  deliver,
  queuedReplies,
  startJournalCleanup,
} from "./delivery";
import { extensionNotifications } from "./extensions";
import { watchFileChanges } from "./file-event";
import { withFileProgress } from "./files/access";
import {
  holdConnection,
  openConnection,
  probeConnection,
  waitForOpen,
} from "./health";
import { localControl } from "./local-actions";
import { startLocalControl } from "./local-control";
import { macUpdatePlatform } from "./mac-update";
import { closeMcpClients, mcpUsers, reconcileMcp, stopMcpClients } from "./mcp";
import {
  desktopUsers,
  reconcileDesktop,
  releaseDesktop,
} from "./plugins/desktop";
import { setMcpShutdown, setShutdownConnection } from "./shutdown";
import { readConfig, audit, baseUrl, configPath } from "./state";
import type { Config } from "./state";
import {
  listSessions,
  extendSessions,
  reconcileSessions,
  revokeSessions,
  installSessionShutdown,
} from "./terminal/sessions";
import { startUi } from "./ui";
import type { UiStatus } from "./ui";
import { checkForUpdate, startUpdates, updateConnected } from "./update";
import { ReconnectController } from "./wake-recovery";

let currentSocket: WebSocket | undefined;

export async function run(): Promise<void> {
  const status: UiStatus = { state: "connecting" };
  const recovery = new ReconnectController({
    isConnected: () => currentSocket !== undefined,
    onActiveTrigger: () => {
      if (currentSocket) {
        probeConnection(currentSocket, 5000, () => recovery.markHealthy());
      }
    },
  });
  const dispatch = localControl(
    readConfig,
    () => status.state,
    () => recovery.trigger("manual")
  );
  await startLocalControl(dispatch);
  installSessionShutdown();
  setMcpShutdown(stopMcpClients);
  await startUpdates(baseUrl, await macUpdatePlatform());
  const config = await waitForConfig();
  const ui = startUi(config, status, dispatch);
  startJournalCleanup();
  const stopWakeMonitor = recovery.startMonitor();
  try {
    for (;;) {
      Object.assign(config, await waitForConfig());
      recovery.beginAttempt();
      const notify = extensionNotifications(config, ui.extensions);
      status.state = "connecting";
      ui.local();
      const wsUrl = `${config.url.replace(/^http/, "ws")}/api/device/connect`;
      const socket = openConnection(wsUrl, {
        Authorization: `Bearer ${config.token}`,
        "X-Hither-Protocol": String(helperProtocolVersion),
      });
      setShutdownConnection(socket);
      const stopWatching = watchConfig(socket, { ...config }, ui.remote);
      let connectedAt = 0;
      try {
        await waitForOpen(socket);
        currentSocket = socket;
        const policyReady = updateConnected()
          .then(async () => await reconcileOnConnect(config))
          .then(async () => await replayQueuedReplies(socket));
        socket.on("message", (frame) => {
          void policyReady
            .then(
              async () =>
                await respond(socket, frame, notify, status, ui.remote)
            )
            .catch((error: unknown) => {
              console.error("reply_failed", error);
            });
        });
        await holdConnection(socket, policyReady, () => {
          connectedAt = Date.now();
          if (status.state !== "update_required") {
            status.state = "connected";
          }
          ui.remote();
          console.log(`Connected ${config.name} to ${config.url}`);
        });
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
      } finally {
        currentSocket = undefined;
        setShutdownConnection(undefined);
        stopWatching();
        socket.terminate();
        await closeMcpClients();
        status.state = "offline";
        ui.local();
      }
      const delayMs = recovery.recordDisconnect(connectedAt);
      await recovery.waitForBackoff(delayMs);
    }
  } finally {
    stopWakeMonitor();
  }
}

async function replayQueuedReplies(socket: WebSocket): Promise<void> {
  for (const reply of await queuedReplies()) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(reply));
    }
  }
}

async function waitForConfig(): Promise<Config> {
  for (;;) {
    try {
      return await readConfig();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("config_read_failed", error);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

function watchConfig(
  socket: WebSocket,
  expected: Config,
  refresh: () => void
): () => void {
  const check = async () => {
    const current = await readConfig();
    if (
      current.token !== expected.token ||
      current.deviceId !== expected.deviceId ||
      current.url !== expected.url
    ) {
      socket.terminate();
    }
  };
  const changed = () => {
    refresh();
    void check().catch(() => socket.terminate());
  };
  try {
    // Reconnect installs a fresh watcher if this one loses the directory.
    const stop = watchFileChanges(configPath, changed, () =>
      socket.terminate()
    );
    changed();
    return stop;
  } catch {
    // Let the connection's error handlers attach before aborting a handshake.
    queueMicrotask(() => socket.terminate());
    return () => {};
  }
}

function parseFrame(frame: WebSocket.RawData): unknown {
  const bytes = Array.isArray(frame)
    ? Buffer.concat(frame)
    : Buffer.isBuffer(frame)
      ? frame
      : Buffer.from(frame);
  return JSON.parse(bytes.toString());
}

async function respond(
  socket: WebSocket,
  frame: WebSocket.RawData,
  notify: ReturnType<typeof extensionNotifications>,
  status: UiStatus,
  refresh: () => void
): Promise<void> {
  let call: Call;
  try {
    const input = parseFrame(frame);
    if (await controlFrame(input, notify, status, refresh)) {
      return;
    }
    call = input as Call;
  } catch {
    return;
  }
  let reply: Result;
  let progress: OperationProgress = { status: "running" };
  const report = (next: OperationProgress) => {
    progress = next;
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ id: call.id, ok: true, progress }));
      } catch {
        socket.terminate();
      }
    }
  };
  // The broker does not apply a silence deadline to queued Terminal exec.
  const heartbeat = call.queuedTerminal
    ? undefined
    : setInterval(() => report(progress), 10_000);
  try {
    reply = await withFileProgress(
      report,
      async () => await deliver(call, await readConfig())
    );
  } catch {
    reply = { id: call.id, ok: false, error: "device_unavailable" };
  } finally {
    clearInterval(heartbeat);
  }
  try {
    await audit(call, reply);
  } catch (error) {
    console.error("audit_failed", error);
  }
  const recipient = call.queuedTerminal ? currentSocket : socket;
  if (recipient?.readyState === WebSocket.OPEN) {
    recipient.send(JSON.stringify(reply));
  }
}

async function reconcileOnConnect(
  config: Awaited<ReturnType<typeof readConfig>>
): Promise<void> {
  const authorities = [
    ...new Set([
      ...listSessions().map((s) => s.authority),
      ...desktopUsers(),
      ...mcpUsers(),
      ...browserUsers(),
    ]),
  ];
  if (!authorities.length) {
    return;
  }
  const data = await api(
    "/api/device/session-policies",
    config.token,
    { authorities },
    config.url
  );
  const { policies } = sessionPoliciesSchema.parse(data);
  reconcileSessions(
    policies.filter((policy) => policy.permissions.terminal !== "off")
  );
  await reconcileDesktop(
    policies
      .filter((policy) => policy.permissions.desktop)
      .map((policy) => policy.authority)
  );
  await reconcileMcp(
    policies
      .filter((policy) => policy.permissions.mcp)
      .map((policy) => policy.authority)
  );
  reconcileBrowser(
    policies
      .filter((policy) => policy.permissions.browser)
      .map((policy) => policy.authority)
  );
}

const revokeFrame = z.object({
  type: z.literal("sessions.revoke"),
  authority: z.string().optional(),
  before: z.number().optional(),
});
const extendFrame = z.object({
  type: z.literal("sessions.extend"),
  authority: z.uuid(),
  expiresAt: z.null(),
});
async function controlFrame(
  input: unknown,
  notify: ReturnType<typeof extensionNotifications>,
  status: UiStatus,
  refresh: () => void
): Promise<boolean> {
  const type = z.object({ type: z.string() }).safeParse(input);
  if (!type.success) {
    return false;
  }
  if (type.data.type === "helper.update_required") {
    status.state = "update_required";
    refresh();
    // Mandatory: install as soon as the helper is idle.
    void checkForUpdate(false).catch((error: unknown) =>
      console.error("update_failed", error)
    );
    return true;
  }
  if (type.data.type === "result.delivered") {
    const frame = z
      .object({ type: z.literal("result.delivered"), id: z.string() })
      .strict()
      .parse(input);
    await confirmDelivery(frame.id);
    return true;
  }
  if (type.data.type === "connections.extensions") {
    await notify(extensionNotice.parse(input).connections);
    return true;
  }
  if (type.data.type === "sessions.extend") {
    extendSessions(extendFrame.parse(input).authority);
    return true;
  }
  if (type.data.type === "sessions.revoke") {
    const frame = revokeFrame.parse(input);
    revokeSessions(frame.authority, frame.before);
    revokeBrowser(frame.authority, frame.before);
    await Promise.all([
      closeMcpClients(frame.authority),
      releaseDesktop(frame.authority, frame.before),
    ]);
    refresh();
    return true;
  }
  throw new Error("unknown_control_frame");
}
