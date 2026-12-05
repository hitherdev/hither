import { delay } from "./delay.js";
import { HitherError } from "./error.js";
import type { Job, QueuedJob, QueuedOperation } from "./jobs.js";
import type {
  Operation,
  OperationArgs,
  OperationResult,
  BulkTransfer,
  BulkUpload,
  Resolution,
} from "./operations.js";

export type { Job, QueuedJob, QueuedOperation, JobStatus } from "./jobs.js";
export {
  startOAuthConnection,
  completeOAuthConnection,
  refreshOAuthConnection,
  type OAuthStart,
  type OAuthCredentials,
} from "./oauth.js";
export {
  requestConnection,
  connectionState,
  waitForConnection,
  type PendingConnection,
  type ConnectionState,
  type ConnectionStatus,
  type ConnectionCredential,
} from "./connect.js";

export { HitherError } from "./error.js";
export type {
  Operation,
  OperationArgs,
  OperationResult,
  OperationResults,
  PendingOperation,
  OperationCall,
  OperationInputs,
  BulkTransfer,
  BulkUpload,
  LocalMcpServer,
  Completeness,
  FilePage,
  FileTraversal,
  Resolution,
  SessionInfo,
  SessionOutput,
} from "./operations.js";
export const defaultUrl = "https://hither.dev";
export interface Device {
  id: string;
  name: string;
  online: boolean;
  updateRequired: boolean;
  last_seen_at: string | null;
  access_expires_at: number | null;
}
export interface OperationStatus {
  id: string;
  device_id: string;
  operation: string;
  status: string;
  started_at: string;
  finished_at: string | null;
}
export interface CallOptions {
  requestId?: string;
  signal?: AbortSignal;
  deadlineInMs?: number;
}
export interface ClientOptions {
  token: string;
  url?: string;
  fetch?: typeof fetch;
}

export class Hither {
  readonly url: string;
  private readonly options: ClientOptions;
  private readonly fetcher: typeof fetch;
  constructor(options: ClientOptions) {
    this.options = options;
    if (!options.token) {
      throw new HitherError("token_required", 400);
    }
    this.url = options.url ?? defaultUrl;
    const url = new URL(this.url);
    if (
      url.protocol !== "https:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    ) {
      throw new HitherError("https_required", 400);
    }
    this.url = this.url.replace(/\/$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  private async request<T>(
    path: string,
    payload?: unknown,
    options: CallOptions = {}
  ): Promise<T> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(70_000),
      ...(options.signal ? [options.signal] : []),
    ]);
    let response: Response;
    try {
      response = await this.fetcher(`${this.url}${path}`, {
        method: payload === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          "Content-Type": "application/json",
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal,
        redirect: "error",
      });
      const data = (await response.json()) as T & { error?: string };
      if (!response.ok) {
        throw new HitherError(
          data.error ?? `http_${response.status}`,
          response.status,
          options.requestId
        );
      }
      return data;
    } catch (error) {
      if (error instanceof HitherError) {
        throw error;
      }
      // A disconnected caller does not cancel a command already delivered to the computer.
      throw new HitherError(
        options.requestId ? "outcome_unknown" : "connection_failed",
        0,
        options.requestId,
        { cause: error }
      );
    }
  }

  async resolve(
    deviceId: string,
    requestId: string,
    options: CallOptions = {}
  ): Promise<Resolution> {
    return await this.request(
      "/api/operations/resolve",
      { deviceId, requestId },
      { signal: options.signal }
    );
  }
  async devices(): Promise<Device[]> {
    return (await this.request<{ devices: Device[] }>("/api/devices")).devices;
  }
  async operations(): Promise<OperationStatus[]> {
    return (
      await this.request<{ operations: OperationStatus[] }>("/api/operations")
    ).operations;
  }

  async device(idOrName: string): Promise<RemoteDevice> {
    const devices = await this.devices();
    const exact = devices.find((device) => device.id === idOrName);
    const matches = exact
      ? [exact]
      : devices.filter((device) => device.name === idOrName);
    const [match] = matches;
    if (match === undefined) {
      throw new HitherError("device_not_found", 404);
    }
    if (matches.length > 1) {
      throw new HitherError("ambiguous_device_name; use device ID", 409);
    }
    return new RemoteDevice(this, match);
  }

  async bulkRequest(url: string, init: RequestInit): Promise<Response> {
    if (new URL(url).origin !== new URL(this.url).origin) {
      throw new HitherError("invalid_bulk_endpoint", 400);
    }
    const timeout =
      init.method === "PUT" || init.method === "POST" ? 120_000 : 3_600_000;
    const signal = AbortSignal.any([
      AbortSignal.timeout(timeout),
      ...(init.signal ? [init.signal] : []),
    ]);
    const response = await this.fetcher(url, {
      ...init,
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      const data = (await response.json()) as { error?: string };
      throw new HitherError(
        data.error ?? "bulk_request_failed",
        response.status
      );
    }
    return response;
  }

  async queue<O extends QueuedOperation>(
    deviceId: string,
    operation: O,
    args: OperationArgs<O>,
    options: CallOptions & {
      /** 60 to 43,200 seconds. Defaults to 30 minutes. */
      expiresInSeconds?: number;
      /** A duration such as "3 hours", a clock time such as "3:30pm", or an ISO time. */
      waitUntil?: string;
      /** IANA time zone for clock times. Defaults to UTC. */
      timeZone?: string;
    } = {}
  ): Promise<QueuedJob> {
    const requestId = options.requestId ?? crypto.randomUUID();
    return await this.request(
      "/api/jobs",
      {
        deviceId,
        operation,
        args,
        requestId,
        expiresInSeconds: options.expiresInSeconds,
        waitUntil: options.waitUntil,
        timeZone: options.timeZone,
      },
      { ...options, requestId }
    );
  }

  async job(jobId: string, options: CallOptions = {}): Promise<Job> {
    return await this.request("/api/jobs/status", { jobId }, options);
  }

  async cancelJob(
    jobId: string,
    options: CallOptions = {}
  ): Promise<Job & { cancelled: boolean }> {
    return await this.request("/api/jobs/cancel", { jobId }, options);
  }

  async waitJob(
    jobId: string,
    options: { signal?: AbortSignal; onUpdate?: (job: Job) => void } = {}
  ): Promise<Job> {
    for (;;) {
      options.signal?.throwIfAborted();
      const job = await this.request<Job>("/api/jobs/wait", { jobId }, options);
      options.onUpdate?.(job);
      if (
        job.status !== "queued" &&
        job.status !== "running" &&
        job.status !== "waiting_on_person"
      ) {
        return job;
      }
    }
  }

  async invoke<O extends Operation>(
    deviceId: string,
    operation: O,
    args: OperationArgs<O>,
    options: CallOptions = {}
  ): Promise<OperationResult<O>> {
    const requestId = options.requestId ?? crypto.randomUUID();
    const reply = await this.request<{
      ok: boolean;
      result: OperationResult<O>;
      error?: string;
    }>(
      "/api/invoke",
      {
        deviceId,
        operation,
        args,
        requestId,
        deadlineInMs: options.deadlineInMs,
      },
      { ...options, requestId }
    );
    if (!reply.ok) {
      throw new HitherError(reply.error ?? "operation_failed", 409, requestId);
    }
    return reply.result;
  }
}

export class RemoteDevice {
  private readonly client: Hither;
  readonly info: Device;
  constructor(client: Hither, info: Device) {
    this.client = client;
    this.info = info;
  }
  async read(
    path: string,
    options?: CallOptions
  ): Promise<OperationResult<"files.read">> {
    return await this.client.invoke(
      this.info.id,
      "files.read",
      { path },
      options
    );
  }
  async write(
    path: string,
    content: string,
    options?: CallOptions
  ): Promise<OperationResult<"files.write">> {
    return await this.client.invoke(
      this.info.id,
      "files.write",
      { path, content },
      options
    );
  }
  async edit(
    path: string,
    oldText: string,
    newText: string,
    options?: CallOptions
  ): Promise<OperationResult<"files.edit">> {
    return await this.client.invoke(
      this.info.id,
      "files.edit",
      { path, edits: [{ oldText, newText }] },
      options
    );
  }
  async exec(
    command: string,
    options: CallOptions & {
      cwd?: string;
      timeoutMs?: number;
      yieldMs?: number;
    } = {}
  ): Promise<OperationResult<"shell.exec">> {
    return await this.client.invoke(
      this.info.id,
      "shell.exec",
      {
        command,
        cwd: options.cwd,
        timeoutMs: options.timeoutMs,
        yieldMs: options.yieldMs,
      },
      options
    );
  }
  async browser(
    name: string,
    args: Record<string, unknown> = {},
    options?: CallOptions & { profile?: string }
  ): Promise<unknown> {
    return await this.client.invoke(
      this.info.id,
      "browser.call",
      { name, arguments: args, profile: options?.profile },
      options
    );
  }

  async exportFile(
    path: string,
    destination?: string,
    options?: CallOptions
  ): Promise<BulkTransfer> {
    return await this.client.invoke(
      this.info.id,
      "bulk.export",
      { path, destination },
      options
    );
  }
  /** Stages an upload that is written to `path` once its parts are complete. */
  async prepareBulkUpload(
    size: number,
    path: string,
    options?: CallOptions
  ): Promise<BulkUpload> {
    return await this.client.invoke(
      this.info.id,
      "bulk.upload",
      { size, path },
      options
    );
  }
  async bulkStatus(
    transferId: string,
    options?: CallOptions
  ): Promise<BulkTransfer> {
    return await this.client.invoke(
      this.info.id,
      "bulk.status",
      { transferId },
      options
    );
  }
  async cancelBulk(
    transferId: string,
    options?: CallOptions
  ): Promise<BulkTransfer> {
    return await this.client.invoke(
      this.info.id,
      "bulk.cancel",
      { transferId },
      options
    );
  }
  async waitBulk(
    transferId: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<BulkTransfer> {
    const signal = AbortSignal.any([
      ...(options.timeoutMs === undefined
        ? []
        : [AbortSignal.timeout(options.timeoutMs)]),
      ...(options.signal ? [options.signal] : []),
    ]);
    for (;;) {
      signal.throwIfAborted();
      const status = await this.bulkStatus(transferId, { signal });
      if (["ready", "completed"].includes(status.status)) {
        return status;
      }
      if (["failed", "cancelled", "expired"].includes(status.status)) {
        throw new HitherError(status.error ?? `transfer_${status.status}`, 409);
      }
      await delay(1000, signal);
    }
  }
  async *downloadBulk(
    path: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): AsyncGenerator<Uint8Array> {
    const job = await this.exportFile(path, undefined, options);
    try {
      const status = await this.waitBulk(job.transferId, options);
      if (!status.downloadUrl) {
        throw new HitherError("download_url_required", 409);
      }
      const response = await this.client.bulkRequest(status.downloadUrl, {
        signal: options.signal,
      });
      if (!response.body) {
        throw new HitherError("download_body_required", 409);
      }
      const reader = response.body.getReader();
      let received = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          received += value.byteLength;
          if (received > Number(status.size)) {
            throw new HitherError("bulk_size_mismatch", 409);
          }
          yield value;
        }
        if (received !== status.size) {
          throw new HitherError("bulk_size_mismatch", 409);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
    } finally {
      await this.cancelBulk(job.transferId).catch(() => {});
    }
  }
  async uploadBulk(
    path: string,
    source: AsyncIterable<Uint8Array>,
    size: number,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<BulkTransfer> {
    const job = await this.prepareBulkUpload(size, path, options);
    let number = 0;
    let sent = 0;
    let completed: Response;
    try {
      for await (const bytes of bulkChunks(source, job.partSize)) {
        sent += bytes.byteLength;
        if (sent > size) {
          throw new HitherError("bulk_size_mismatch", 400);
        }
        const url = new URL(job.uploadUrl);
        url.searchParams.set("partNumber", String(++number));
        const response = await this.client.bulkRequest(url.toString(), {
          method: "PUT",
          body: bytes,
          signal: options.signal,
          headers: {
            "Content-Length": String(bytes.byteLength),
          },
        });
        await response.json();
      }
      if (sent !== size) {
        throw new HitherError("bulk_size_mismatch", 400);
      }
      completed = await this.client.bulkRequest(job.completeUrl, {
        method: "POST",
        signal: options.signal,
      });
    } catch (error) {
      await this.cancelBulk(job.transferId).catch(() => {});
      throw error;
    }
    await completed.json();
    return await this.waitBulk(job.transferId, options);
  }
}

async function* bulkChunks(
  source: AsyncIterable<Uint8Array>,
  size: number
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  let buffer = new Uint8Array(size);
  let used = 0;
  let yielded = false;
  for await (const input of source) {
    let offset = 0;
    while (offset < input.byteLength) {
      const count = Math.min(size - used, input.byteLength - offset);
      buffer.set(input.subarray(offset, offset + count), used);
      used += count;
      offset += count;
      if (used === size) {
        yield buffer;
        yielded = true;
        buffer = new Uint8Array(size);
        used = 0;
      }
    }
  }
  if (used || !yielded) {
    yield buffer.subarray(0, used);
  }
}
