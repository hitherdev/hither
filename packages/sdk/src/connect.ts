import { delay } from "./delay.js";
import { HitherError } from "./error.js";

const states = ["pending", "active", "ended"] as const;
export type ConnectionState = (typeof states)[number];
export interface ConnectionStatus {
  connectionId: string;
  status: ConnectionState;
  endedReason: string | null;
  online: boolean;
  deviceId: string | null;
  deviceName: string | null;
  expiresAt: number | null;
}
export interface PendingConnection {
  url: string;
  connectionId: string;
  setupUrl: string;
  agentToken: string;
  expiresAt: number;
}
export interface ConnectionCredential {
  token: string;
  deviceId: string;
  expiresAt: number | null;
  mcpUrl: string;
}
async function call(
  url: string,
  path: string,
  method: string,
  key?: string,
  data?: unknown,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const response = await fetch(new URL(path, url), {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal,
    redirect: "error",
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      isRecord(result) && typeof result.error === "string"
        ? result.error
        : `http_${response.status}`;
    throw new HitherError(code, response.status);
  }
  if (!isRecord(result)) {
    throw new HitherError("invalid_response", response.status);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string") {
    throw new HitherError("invalid_response", 200);
  }
  return value;
}

function nullableStringField(
  data: Record<string, unknown>,
  key: string
): string | null {
  if (data[key] === null) {
    return null;
  }
  return stringField(data, key);
}

function numberField(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HitherError("invalid_response", 200);
  }
  return value;
}

export async function requestConnection(options: {
  url: string;
  token: string;
  temporary?: boolean;
  permissions?: (
    | "read"
    | "write"
    | "terminal"
    | "browser"
    | "desktop"
    | "mcp"
  )[];
  durationSeconds?: number;
}): Promise<PendingConnection> {
  const data = await call(
    options.url,
    "/api/connect/request",
    "POST",
    options.token,
    {
      temporary: options.temporary,
      permissions: options.permissions,
      durationSeconds: options.durationSeconds,
    }
  );
  return {
    url: new URL(options.url).origin,
    connectionId: stringField(data, "connectionId"),
    setupUrl: stringField(data, "setupUrl"),
    agentToken: options.token,
    expiresAt: numberField(data, "expiresAt"),
  };
}
export async function connectionState(
  pending: PendingConnection,
  signal?: AbortSignal
): Promise<ConnectionStatus> {
  const data = await call(
    pending.url,
    `/api/connections/${pending.connectionId}`,
    "GET",
    pending.agentToken,
    undefined,
    signal
  );
  const status = states.find((value) => value === data.status);
  if (!status || typeof data.online !== "boolean") {
    throw new HitherError("invalid_response", 200);
  }
  return {
    connectionId: stringField(data, "connectionId"),
    status,
    endedReason: nullableStringField(data, "endedReason"),
    online: data.online,
    deviceId: nullableStringField(data, "deviceId"),
    deviceName: nullableStringField(data, "deviceName"),
    expiresAt: data.expiresAt === null ? null : numberField(data, "expiresAt"),
  };
}
export async function waitForConnection(
  pending: PendingConnection,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<ConnectionCredential> {
  const deadline = Date.now() + (options.timeoutMs ?? 600_000);
  while (Date.now() < deadline) {
    options.signal?.throwIfAborted();
    const state = await connectionState(pending, options.signal);
    if (state.status === "ended") {
      throw new Error(`connection_${state.endedReason}`);
    }
    if (state.status === "active" && state.deviceId) {
      return {
        token: pending.agentToken,
        deviceId: state.deviceId,
        expiresAt: state.expiresAt,
        mcpUrl: `${pending.url}/mcp`,
      };
    }
    await delay(
      Math.min(2000, Math.max(0, deadline - Date.now())),
      options.signal
    );
  }
  throw new Error("connection_wait_timeout");
}
