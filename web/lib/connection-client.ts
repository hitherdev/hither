import { connectionView } from "../../src/server/connections/view";
import type { ConnectionView } from "../../src/server/connections/view";
import type { Permissions } from "../../src/shared/permissions";

export type { Permissions } from "../../src/shared/permissions";
export type { ConnectionView } from "../../src/server/connections/view";
export { connectionEnded } from "../../src/server/connections/view";

export class ConnectionRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(connectionError(status));
    this.name = "ConnectionRequestError";
    this.status = status;
  }
}

async function connectionRequest(path: string, key: string, body?: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new ConnectionRequestError(response.status);
  }
  return await response.json();
}

function connectionError(status: number) {
  if (status === 401) {
    return "This setup link isn’t valid. Ask your agent for a new one.";
  }
  if (status === 404) {
    return "Connection requests aren’t available on this deployment yet.";
  }
  if (status === 400) {
    return "That choice can only be made on the computer.";
  }
  if (status === 409) {
    return "This connection has ended or changed. Reload the page to see where it stands.";
  }
  return "We couldn’t reach your connection. Check again in a moment.";
}

export async function readConnection(key: string): Promise<ConnectionView> {
  return connectionView.parse(
    await connectionRequest("/api/connect/view", key)
  );
}

export async function stopConnection(key: string) {
  await connectionRequest("/api/connect/cancel", key);
}

export async function saveConnectionPermissions(
  key: string,
  permissions: Permissions
): Promise<Permissions> {
  const reply = (await connectionRequest(
    "/api/connect/permissions",
    key,
    permissions.terminal === "full"
      ? { ...permissions, terminal: "sandboxed" }
      : permissions
  )) as { permissions: Permissions };
  return reply.permissions;
}
