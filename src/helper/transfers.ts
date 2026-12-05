import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import {
  access,
  constants,
  mkdir,
  open,
  rename,
  rm,
  stat,
  statfs,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { transferHandle } from "../shared/handle";
import { mediaType, mimeTypeForPath } from "../shared/media";
import { transientTransferFailures } from "../shared/protocol";
import { beginWork } from "./activity";
import { holdAwake } from "./keep-awake";

export interface BulkJob {
  transferId: string;
  path: string;
  endpoint: string;
  size?: number;
}
interface Hooks {
  check: () => Promise<void>;
  finished: (ok: boolean, error?: string) => Promise<void>;
  /** The wait before the first retry, doubling after each; 500 ms unless set. */
  retryMs?: number;
  /** Keeps the computer awake until the release is called; `holdAwake` unless set. */
  keepAwake?: (reason: string) => () => void;
}
type Direction = "export" | "upload";
const active = new Set<string>();
const maxBytes = 10 * 1024 ** 3;
// The service keeps four on the computer; this only stops a runaway, with
// room for a new transfer that arrives before a finished one is forgotten.
const maxActive = 8;
/** The service fails or requeues work it hasn't heard about for 10 minutes. */
const heartbeatMs = 2 * 60_000;
/** Statuses in which the helper should keep working. */
const workingStatuses: Record<Direction, string[]> = {
  export: ["pending", "initializing", "uploading", "completing", "ready"],
  upload: ["delivering", "completed"],
};

function actionUrl(endpoint: string, action: string): URL {
  const url = new URL(endpoint);
  url.searchParams.set("action", action);
  return url;
}

/** Quick in-place retries after a request or download that failed in passing. */
const retries = 3;
const defaultRetryMs = 500;
const requestTimeoutMs = 120_000;

async function replyBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    // A proxy's error page instead of the service's reply; a dropped body stays a TypeError.
    throw error instanceof SyntaxError ? new Error("bulk_server_error") : error;
  }
}

/** The service's JSON reply, or its refusal code as the thrown error. */
async function parseReply(
  response: Response
): Promise<Record<string, unknown>> {
  if (response.status >= 500 || response.status === 429) {
    await response.body?.cancel();
    throw new Error("bulk_server_error");
  }
  const data = await replyBody(response);
  if (typeof data !== "object" || data === null) {
    throw new Error("bulk_server_error");
  }
  const record = data as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof record.error === "string" ? record.error : "bulk_request_failed"
    );
  }
  return record;
}

async function send(
  url: URL,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(requestTimeoutMs);
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return await parseReply(response);
}

async function request(
  endpoint: string,
  action: string,
  payload: unknown,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  return await send(
    actionUrl(endpoint, action),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    signal
  );
}

/** Whether a failed attempt may be repeated where it stopped. */
function resumable(error: unknown, signal: AbortSignal): boolean {
  return (
    !signal.aborted && transientTransferFailures.has(transferFailure(error))
  );
}

/**
 * Runs `attempt`, repeating it after a network drop or server error up to
 * three times with doubling waits. A refusal is never repeated.
 */
async function retrying<T>(
  attempt: () => Promise<T>,
  signal: AbortSignal,
  retryMs: number
): Promise<T> {
  for (let failures = 1; ; failures++) {
    try {
      return await attempt();
    } catch (error) {
      if (!resumable(error, signal) || failures > retries) {
        throw error;
      }
    }
    await delay(retryMs * 2 ** (failures - 1), undefined, { signal });
  }
}

/** Tells the service the export's size and type; it answers with the part size. */
async function initializeExport(
  job: BulkJob,
  file: FileHandle,
  size: number,
  signal: AbortSignal
): Promise<number> {
  const prefix = Buffer.alloc(12);
  await file.read(prefix, 0, 12, 0);
  const started = await request(
    job.endpoint,
    "initialize",
    {
      size,
      filename: basename(job.path),
      mimeType:
        mediaType(prefix) ??
        mimeTypeForPath(job.path) ??
        "application/octet-stream",
    },
    signal
  );
  const partSize = Number(started.partSize);
  if (!Number.isSafeInteger(partSize) || partSize < 1) {
    throw new Error("bulk_request_failed");
  }
  return partSize;
}

async function readPart(
  file: FileHandle,
  offset: number,
  size: number
): Promise<Buffer<ArrayBuffer>> {
  const bytes = Buffer.alloc(size);
  let filled = 0;
  while (filled < size) {
    const { bytesRead } = await file.read(
      bytes,
      filled,
      size - filled,
      offset + filled
    );
    if (!bytesRead) {
      throw new Error("source_file_changed");
    }
    filled += bytesRead;
  }
  return bytes;
}

async function putPart(
  job: BulkJob,
  number: number,
  bytes: Buffer<ArrayBuffer>,
  signal: AbortSignal
): Promise<void> {
  const url = actionUrl(job.endpoint, "part");
  url.searchParams.set("partNumber", String(number));
  await send(
    url,
    {
      method: "PUT",
      body: bytes,
      headers: {
        "Content-Length": String(bytes.length),
      },
    },
    signal
  );
}

/** An export this big, or this far from done at its pace so far, keeps the computer awake. */
const longExportBytes = 256 * 1024 ** 2;
const longExportMs = 2 * 60_000;

/** Holds the computer awake, at most once, while an export looks long. */
function exportLease(size: number, hold: (reason: string) => () => void) {
  const started = performance.now();
  let sent = 0;
  let release: (() => void) | undefined;
  const acquire = () => {
    release ??= hold("Sending a file to Hither");
  };
  if (size >= longExportBytes) {
    acquire();
  }
  return {
    sent: (bytes: number) => {
      sent += bytes;
      const elapsed = performance.now() - started;
      if (
        sent > 0 &&
        elapsed > 0 &&
        ((size - sent) / sent) * elapsed >= longExportMs
      ) {
        acquire();
      }
    },
    release: () => release?.(),
  };
}

/** Uploads every part with six workers; the first to fail stops the rest. */
async function sendParts(
  job: BulkJob,
  file: FileHandle,
  sizes: { file: number; part: number; sent: (bytes: number) => void },
  hooks: Hooks,
  signal: AbortSignal
): Promise<void> {
  const count = Math.max(1, Math.ceil(sizes.file / sizes.part));
  const stop = new AbortController();
  const shared = AbortSignal.any([signal, stop.signal]);
  let next = 1;
  const worker = async () => {
    try {
      while (next <= count) {
        shared.throwIfAborted();
        const number = next++;
        await hooks.check();
        const offset = (number - 1) * sizes.part;
        const bytes = await readPart(
          file,
          offset,
          Math.min(sizes.part, Math.max(0, sizes.file - offset))
        );
        await retrying(
          async () => await putPart(job, number, bytes, shared),
          shared,
          hooks.retryMs ?? defaultRetryMs
        );
        sizes.sent(bytes.length);
      }
    } catch (error) {
      stop.abort(error);
      throw error;
    }
  };
  // Settle all workers before the caller closes the shared file handle.
  await Promise.allSettled(Array.from({ length: Math.min(6, count) }, worker));
  if (stop.signal.aborted) {
    throw stop.signal.reason;
  }
}

async function sendFile(
  job: BulkJob,
  hooks: Hooks,
  signal: AbortSignal
): Promise<void> {
  const file = await open(job.path, "r");
  let lease: ReturnType<typeof exportLease> | undefined;
  try {
    const initial = await file.stat();
    if (!initial.isFile()) {
      throw new Error("regular_file_required");
    }
    if (initial.size > maxBytes) {
      throw new Error("invalid_transfer_size");
    }
    const partSize = await initializeExport(job, file, initial.size, signal);
    lease = exportLease(initial.size, hooks.keepAwake ?? holdAwake);
    await sendParts(
      job,
      file,
      { file: initial.size, part: partSize, sent: lease.sent },
      hooks,
      signal
    );
    const final = await file.stat();
    if (
      initial.size !== final.size ||
      initial.mtimeMs !== final.mtimeMs ||
      initial.ctimeMs !== final.ctimeMs
    ) {
      throw new Error("source_file_changed");
    }
    await hooks.check();
    await retrying(
      async () => await request(job.endpoint, "complete", {}, signal),
      signal,
      hooks.retryMs ?? defaultRetryMs
    );
  } finally {
    lease?.release();
    await file.close();
  }
}

async function* responseChunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      yield value;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

/** Why the service refused a delivery's download, as a failure code. */
function downloadRefusal(status: number): string {
  if (status >= 500 || status === 429) {
    return "bulk_download_failed";
  }
  // A revoked key, a changed connection or an ended transfer: never retried.
  return [401, 403, 404, 409, 410].includes(status)
    ? "transfer_not_active"
    : "bulk_download_rejected";
}

/**
 * The file offset a download body starts at, or null when it doesn't line
 * up. A full body starts at 0; a partial one must start at `offset` of a
 * file of `size` bytes, so a proxy that drops `Range` can't corrupt the file.
 */
function bodyStart(
  response: Response,
  offset: number,
  size: number
): number | null {
  if (response.status === 200) {
    return 0;
  }
  const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(
    response.headers.get("Content-Range") ?? ""
  );
  return response.status === 206 &&
    Number(range?.[1]) === offset &&
    Number(range?.[2]) === size
    ? offset
    : null;
}

/** One download request, written into `file` from `progress.received` on. */
async function downloadAttempt(
  job: BulkJob,
  file: FileHandle,
  progress: { received: number },
  signal: AbortSignal
): Promise<void> {
  const size = Number(job.size);
  const response = await fetch(actionUrl(job.endpoint, "download"), {
    signal,
    redirect: "error",
    headers:
      progress.received > 0 ? { Range: `bytes=${progress.received}-` } : {},
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(downloadRefusal(response.status));
  }
  const start = bodyStart(response, progress.received, size);
  if (start === null || !response.body) {
    await response.body?.cancel();
    throw new Error("bulk_download_failed");
  }
  progress.received = start;
  for await (const chunk of responseChunks(
    response.body as ReadableStream<Uint8Array>
  )) {
    if (progress.received + chunk.length > size) {
      throw new Error("bulk_size_mismatch");
    }
    await file.write(chunk, 0, chunk.length, progress.received);
    progress.received += chunk.length;
  }
}

/**
 * Downloads the delivery into `file` and closes it. After a network drop or
 * server error it resumes from the bytes it has with a `Range` request,
 * giving up after three attempts in a row that add nothing. Returns the
 * bytes written.
 */
async function downloadInto(
  job: BulkJob,
  file: FileHandle,
  signal: AbortSignal,
  retryMs: number
): Promise<number> {
  const progress = { received: 0 };
  try {
    for (let failures = 0; ;) {
      const before = progress.received;
      try {
        await downloadAttempt(job, file, progress, signal);
        return progress.received;
      } catch (error) {
        failures = progress.received > before ? 1 : failures + 1;
        if (!resumable(error, signal) || failures > retries) {
          throw error;
        }
      }
      await delay(retryMs * 2 ** (failures - 1), undefined, {
        signal,
      });
    }
  } finally {
    await file.close();
  }
}

async function receiveFile(
  job: BulkJob,
  hooks: Hooks,
  signal: AbortSignal
): Promise<void> {
  // Fixed-length sibling name stays within 255-byte filename limits while
  // keeping the final rename atomic on the same filesystem.
  await checkUploadDestination(job.path, Number(job.size));
  const temp = join(
    dirname(job.path),
    `.hither-${randomBytes(8).toString("hex")}.part`
  );
  await mkdir(dirname(job.path), { recursive: true });
  let created = false;
  try {
    const file = await open(temp, "wx", 0o600);
    created = true;
    const retryMs = hooks.retryMs ?? defaultRetryMs;
    if ((await downloadInto(job, file, signal, retryMs)) !== job.size) {
      throw new Error("bulk_size_mismatch");
    }
    await hooks.check();
    // Recheck authorization immediately before replacing the destination.
    const current = await request(job.endpoint, "check", {}, signal);
    if (current.status !== "delivering") {
      throw new Error("transfer_not_active");
    }
    await rename(temp, job.path);
    created = false;
    await request(job.endpoint, "delivered", {}, signal);
  } finally {
    if (created) {
      await rm(temp, { force: true });
    }
  }
}

/** A failure that may pass, so a heartbeat doesn't stop the transfer for it. */
function transient(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    transientTransferFailures.has(transferFailure(error))
  );
}

/** The low-level network code behind a failure, like `ECONNRESET`, if any. */
function networkCode(error: unknown): string | undefined {
  for (let current = error, depth = 0; depth < 4; depth++) {
    if (!(current instanceof Error)) {
      return undefined;
    }
    const { code } = current as NodeJS.ErrnoException;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(code)) {
      return code;
    }
    current = current.cause;
  }
  return undefined;
}

/** Tells the service the transfer is alive and stops it once the service no longer wants it. */
async function sendHeartbeat(
  direction: Direction,
  job: BulkJob,
  controller: AbortController
): Promise<void> {
  try {
    const reply = await request(job.endpoint, "check", {}, controller.signal);
    if (!workingStatuses[direction].includes(String(reply.status))) {
      controller.abort(new Error("transfer_not_active"));
    }
  } catch (error) {
    if (!transient(error)) {
      controller.abort(error);
    }
  }
}

function startHeartbeat(
  direction: Direction,
  job: BulkJob,
  controller: AbortController
) {
  return setInterval(() => {
    void sendHeartbeat(direction, job, controller);
  }, heartbeatMs);
}

async function runJob(
  direction: Direction,
  job: BulkJob,
  hooks: Hooks
): Promise<void> {
  const controller = new AbortController();
  const heartbeat = startHeartbeat(direction, job, controller);
  const accessCheck = setInterval(() => {
    hooks.check().catch((error: unknown) => {
      controller.abort(error);
    });
  }, 1000);
  let failure: string | undefined;
  try {
    if (direction === "export") {
      await sendFile(job, hooks, controller.signal);
    } else {
      await receiveFile(job, hooks, controller.signal);
    }
  } catch (error) {
    const reason: unknown = controller.signal.reason ?? error;
    failure = transferFailure(reason);
    // Codes only: messages and URLs name host paths and capability keys.
    console.error("bulk_transfer_failed", {
      direction,
      failure,
      network: networkCode(reason),
    });
    try {
      await request(job.endpoint, "fail", { error: failure });
    } catch {
      /* Revoked/expired jobs are removed by cleanup. */
    }
  } finally {
    clearInterval(heartbeat);
    clearInterval(accessCheck);
    active.delete(job.transferId);
    await hooks.finished(failure === undefined, failure);
  }
}

function missingAsNull(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") {
    return null;
  }
  throw error;
}

/** The closest existing folder at or above `path`. */
async function nearestFolder(path: string): Promise<string> {
  for (let current = path; ; current = dirname(current)) {
    const info = await stat(current).catch(missingAsNull);
    if (info) {
      if (!info.isDirectory()) {
        throw new Error("destination_parent_not_folder");
      }
      return current;
    }
    if (dirname(current) === current) {
      throw new Error("file_not_found");
    }
  }
}

/**
 * Whether `size` bytes could be written to `path`: it isn't a folder, the
 * nearest existing folder above it is writable and has the free space.
 * Throws a short failure code otherwise.
 */
export async function checkUploadDestination(
  path: string,
  size: number
): Promise<void> {
  try {
    const existing = await stat(path).catch(missingAsNull);
    if (existing?.isDirectory()) {
      throw new Error("destination_is_directory");
    }
    const folder = await nearestFolder(dirname(path));
    await access(folder, constants.W_OK);
    const space = await statfs(folder);
    if (space.bavail * space.bsize < size) {
      throw new Error("disk_full");
    }
  } catch (error) {
    throw new Error(transferFailure(error), { cause: error });
  }
}

const errnoFailures: Record<string, string> = {
  ENOENT: "file_not_found",
  ENOTDIR: "file_not_found",
  EACCES: "file_access_denied",
  EPERM: "file_access_denied",
  EISDIR: "regular_file_required",
  ENOSPC: "disk_full",
  EROFS: "read_only_file_system",
};

function errnoFailure(error: Error): string | undefined {
  const errno = (error as NodeJS.ErrnoException).code;
  return errno && Object.hasOwn(errnoFailures, errno)
    ? errnoFailures[errno]
    : undefined;
}

/**
 * A short code for why a transfer failed. Node's messages name host paths, so
 * only Hither's own codes and known errno codes leave the computer.
 */
export function transferFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return "bulk_transfer_failed";
  }
  const mapped = errnoFailure(error);
  if (mapped) {
    return mapped;
  }
  if (error.name === "TimeoutError") {
    return "bulk_network_timeout";
  }
  if (error.name === "AbortError" && error.cause !== undefined) {
    return transferFailure(error.cause);
  }
  const code = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?::|$)/.exec(
    error.message
  )?.[1];
  if (code && code.length <= 64) {
    return code;
  }
  return error instanceof TypeError
    ? "bulk_network_error"
    : "bulk_transfer_failed";
}

export async function startBulkJob(
  direction: Direction,
  job: BulkJob,
  origin: string,
  hooks: Hooks
) {
  const url = new URL(job.endpoint);
  if (url.origin !== new URL(origin).origin || url.pathname !== "/api/bulk") {
    throw new Error("invalid_bulk_endpoint");
  }
  if (!transferHandle.safeParse(job.transferId).success) {
    throw new Error("invalid_transfer");
  }
  if (active.has(job.transferId)) {
    throw new Error("bulk_already_running");
  }
  if (active.size >= maxActive) {
    throw new Error("bulk_device_busy");
  }
  if (direction === "export" && !(await stat(job.path)).isFile()) {
    throw new Error("regular_file_required");
  }
  const finish = beginWork();
  if (!finish) {
    throw new Error("bulk_device_busy");
  }
  active.add(job.transferId);
  void runJob(direction, job, hooks)
    .finally(finish)
    .catch(() => {
      /* Audit failures must not become unhandled rejections. */
    });
  return { transferId: job.transferId, status: "accepted" };
}
