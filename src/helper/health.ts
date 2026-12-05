import { WebSocket } from "ws";

interface HealthTiming {
  heartbeatMs: number;
  pongTimeoutMs: number;
}

/**
 * Starts a helper connection. The deadline covers TCP connect and the upgrade
 * reply: a Mac that sleeps mid-handshake can lose the reply and otherwise
 * leave the socket connecting forever, with no error to trigger a retry.
 */
export function openConnection(
  url: string,
  headers: Record<string, string>,
  handshakeTimeoutMs = 15_000
): WebSocket {
  return new WebSocket(url, { headers, handshakeTimeout: handshakeTimeoutMs });
}

/** Resolves when the upgrade succeeds; rejects on error, timeout or refusal. */
export async function waitForOpen(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) => {
      reject(new Error(`connection_http_${response.statusCode}`));
    });
  });
}

/**
 * Holds a helper socket until close. Installs the close listener and starts
 * heartbeats before awaiting `ready` so a drop during reconciliation is never
 * missed; rejects if `ready` fails while the socket stays open.
 */
export async function holdConnection(
  socket: WebSocket,
  ready: Promise<void>,
  onConnected: () => void,
  timing?: HealthTiming
): Promise<void> {
  const closed = new Promise<void>((resolve) => {
    socket.once("close", () => {
      resolve();
    });
    socket.once("error", () => {
      resolve();
    });
  });
  const stopHealth = watchConnection(
    socket,
    timing?.heartbeatMs,
    timing?.pongTimeoutMs
  );
  try {
    await Promise.race([ready, closed]);
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    onConnected();
    await closed;
  } finally {
    stopHealth();
  }
}

// Protocol ping/pong preserves broker hibernation. A separate pong deadline
// detects a dead connection promptly instead of waiting another full interval.
export function watchConnection(
  socket: WebSocket,
  heartbeatMs = 30_000,
  pongTimeoutMs = 10_000
): () => void {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const pong = () => {
    clearTimeout(deadline);
    deadline = undefined;
  };
  const interval = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN || deadline) {
      return;
    }
    socket.ping();
    deadline = setTimeout(() => {
      socket.terminate();
    }, pongTimeoutMs);
  }, heartbeatMs);
  socket.on("pong", pong);
  return () => {
    clearInterval(interval);
    clearTimeout(deadline);
    socket.off("pong", pong);
  };
}

const activeProbes = new WeakSet<WebSocket>();

/**
 * Send one immediate protocol ping to confirm a socket survived sleep or a
 * network switch. Healthy sockets answer pong with zero broker writes; stale
 * sockets terminate within pongTimeoutMs so reconnect runs right away.
 */
export function probeConnection(
  socket: WebSocket,
  pongTimeoutMs = 5000,
  onHealthy?: () => void
): () => void {
  if (socket.readyState !== WebSocket.OPEN || activeProbes.has(socket)) {
    return () => {};
  }
  activeProbes.add(socket);
  const cleanup = () => {
    clearTimeout(deadline);
    socket.off("pong", handlePong);
    socket.off("close", cleanup);
    socket.off("error", cleanup);
    activeProbes.delete(socket);
  };
  const handlePong = () => {
    cleanup();
    onHealthy?.();
  };
  const deadline = setTimeout(() => {
    cleanup();
    socket.terminate();
  }, pongTimeoutMs);
  socket.once("pong", handlePong);
  socket.once("close", cleanup);
  socket.once("error", cleanup);
  try {
    socket.ping();
  } catch {
    cleanup();
    socket.terminate();
  }
  return cleanup;
}

/** Give an intentional stop a bounded opportunity to finish the close handshake. */
export async function closeConnection(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => socket.terminate(), 2000);
    socket.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
    if (socket.readyState === WebSocket.CONNECTING) {
      socket.terminate();
      return;
    }
    socket.close(1001, "helper_stopping");
  });
}
