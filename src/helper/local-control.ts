import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import type { Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import { localOperations } from "./local-protocol";
import type {
  LocalDispatch,
  LocalOperation,
  LocalInput,
  LocalOutput,
} from "./local-protocol";
import { stateDir } from "./state";

const endpointPath = join(stateDir, "local-control.json");
const host = "127.0.0.1";
const key = z.string().regex(/^[0-9a-f]{64}$/);
const endpoint = z.object({ port: z.int().min(1).max(65_535), key });
const request = z.strictObject({
  key,
  operation: z.enum(
    Object.keys(localOperations) as [LocalOperation, ...LocalOperation[]]
  ),
  input: z.unknown(),
});
const response = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

async function readMessage(socket: Socket, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    const data: unknown = chunk;
    if (!Buffer.isBuffer(data)) {
      throw new TypeError("invalid_local_control_message");
    }
    size += data.length;
    if (size > maxBytes) {
      throw new Error("local_control_message_too_large");
    }
    chunks.push(data);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

async function answer(
  socket: Socket,
  secret: Buffer,
  dispatch: LocalDispatch
): Promise<void> {
  const timer = setTimeout(() => socket.destroy(), 2000);
  let authenticated = false;
  try {
    const value = await readMessage(socket, 16 * 1024);
    const credential = z.object({ key }).safeParse(value);
    if (
      !credential.success ||
      !timingSafeEqual(secret, Buffer.from(credential.data.key, "hex"))
    ) {
      return;
    }
    authenticated = true;
    clearTimeout(timer);
    const command = request.parse(value);
    const input = localOperations[command.operation].input.parse(command.input);
    const result = await dispatch(command.operation, input);
    socket.write(JSON.stringify({ ok: true, result }));
  } catch (error) {
    if (!authenticated) {
      return;
    }
    socket.write(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    );
  } finally {
    clearTimeout(timer);
    socket.end();
  }
}

export async function startLocalControl(
  dispatch: LocalDispatch
): Promise<() => Promise<void>> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700);
  const ownership = claimStateDirectory();
  let published = false;
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    try {
      if (published) {
        rmSync(endpointPath, { force: true });
      }
    } finally {
      ownership.close();
    }
  };
  process.once("exit", release);
  const secret = randomBytes(32);
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => socket.destroy());
    void answer(socket, secret, dispatch).catch(() => socket.destroy());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("local_control_address_unavailable");
    }
    await publishEndpoint({ port: address.port, key: secret.toString("hex") });
    published = true;
  } catch (error) {
    server.close();
    release();
    process.off("exit", release);
    throw error;
  }
  server.on("error", (error) => console.error("local_control_failed", error));
  server.unref();
  return async () => {
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    } finally {
      release();
      process.off("exit", release);
    }
  };
}
function claimStateDirectory(): DatabaseSync {
  // SQLite supplies a cross-platform OS lock released even after SIGKILL;
  // this database holds no application rows or duplicate helper status.
  const ownership = new DatabaseSync(join(stateDir, "helper.lock"));
  try {
    // Reserve the single writer without upgrading past another starter's read
    // lock; concurrent EXCLUSIVE upgrades can both fail with SQLITE_BUSY.
    ownership.exec("BEGIN IMMEDIATE");
    return ownership;
  } catch (error) {
    ownership.close();
    if (z.object({ errcode: z.literal(5) }).safeParse(error).success) {
      throw new HelperAlreadyRunningError();
    }
    throw error;
  }
}
class HelperAlreadyRunningError extends Error {
  constructor() {
    super("helper_already_running");
    this.name = "HelperAlreadyRunningError";
  }
}
export function helperRunning(): boolean {
  if (!existsSync(join(stateDir, "helper.lock"))) {
    return false;
  }
  try {
    const ownership = claimStateDirectory();
    ownership.close();
    return false;
  } catch (error) {
    if (error instanceof HelperAlreadyRunningError) {
      return true;
    }
    throw error;
  }
}
async function publishEndpoint(value: z.infer<typeof endpoint>): Promise<void> {
  const temporary = join(stateDir, `local-control-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, endpointPath);
  } catch (error) {
    await rm(temporary, { force: true }).catch((cleanupError: unknown) =>
      console.error("endpoint_cleanup_failed", cleanupError)
    );
    throw error;
  }
}
export class HelperStoppedError extends Error {
  constructor(cause: unknown) {
    super("Hither isn't running. Start Hither, then try again.", { cause });
    this.name = "HelperStoppedError";
  }
}

export async function contactHelper<K extends LocalOperation>(
  operation: K,
  input: LocalInput<K>
): Promise<LocalOutput<K>> {
  if (!helperRunning()) {
    throw new HelperStoppedError(undefined);
  }
  let target: z.infer<typeof endpoint>;
  try {
    target = endpoint.parse(JSON.parse(await readFile(endpointPath, "utf-8")));
  } catch (error) {
    throw new HelperStoppedError(error);
  }
  const socket = createConnection({ host, port: target.port });
  const timer = setTimeout(
    () =>
      socket.destroy(
        new Error(
          "The helper did not acknowledge this request. Its outcome is unknown; check Hither before trying again."
        )
      ),
    ["sessions.list", "status", "connection.reconnect"].includes(operation)
      ? 2000
      : operation === "sessions.kill"
        ? 6000
        : 20 * 60_000
  );
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    }).catch((error: unknown) => {
      throw new HelperStoppedError(error);
    });
    socket.end(JSON.stringify({ key: target.key, operation, input }));
    const reply = response.parse(await readMessage(socket, 1024 * 1024));
    if (!reply.ok) {
      throw new Error(reply.error);
    }
    return localOperations[operation].output.parse(
      reply.result
    ) as LocalOutput<K>;
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
