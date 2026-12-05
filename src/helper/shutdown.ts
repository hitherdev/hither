import type { WebSocket } from "ws";

import { closeConnection } from "./health";

let socket: WebSocket | undefined;
let stopping = false;
let stopClients: (() => Promise<void>) | undefined;

export function setMcpShutdown(stop: () => Promise<void>): void {
  stopClients = stop;
}

export function setShutdownConnection(connection: WebSocket | undefined): void {
  socket = connection;
}

export function stopHelper(code: number): void {
  if (stopping) {
    return;
  }
  stopping = true;
  const closed = socket ? closeConnection(socket) : Promise.resolve();
  void Promise.allSettled([closed, stopClients?.()]).then((results) => {
    for (const result of results) {
      if (result.status === "rejected") {
        console.error("helper_shutdown_failed", result.reason);
      }
    }
    process.exit(code);
  });
}
