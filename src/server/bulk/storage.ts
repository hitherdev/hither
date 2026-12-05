import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { parseCallId, transferHandle } from "../../shared/handle";
import { transientTransferFailures } from "../../shared/protocol";
import { activePolicy } from "../agents/policy";
import { body, hash, json } from "../http";
import {
  cleanupTransfer,
  moveTransfer,
  objectKey,
  transferBroker,
  verifyTransferKey,
} from "./status";
import type { TransferPart, TransferView } from "./store";
import {
  authorizeTransfer,
  checkTransferActive,
  initializeExport,
  partCount,
  partLength,
  transferFor,
  transferStatus,
} from "./transfers";

/** The size and multipart upload of a transfer still taking parts. */
function uploading(transfer: TransferView): { size: number; uploadId: string } {
  if (
    transfer.status !== "uploading" ||
    transfer.size === null ||
    !transfer.upload_id
  ) {
    throw new ApiError("transfer_not_uploading", 409);
  }
  return { size: transfer.size, uploadId: transfer.upload_id };
}

function expectedPart(size: number, number: number): number {
  if (!Number.isInteger(number) || number < 1 || number > partCount(size)) {
    throw new ApiError("invalid_part_number", 400);
  }
  return partLength(size, number);
}

/**
 * Streams a part's body to R2 inside the runtime, with no JavaScript per
 * chunk; R2 gets the exact length up front. A body that breaks before R2
 * gives up was cut short by the client, so it is refused as the wrong size.
 */
async function streamPart(
  request: Request,
  expected: number,
  send: (body: ReadableStream) => Promise<R2UploadedPart>
): Promise<R2UploadedPart> {
  const fixed = new FixedLengthStream(expected);
  let truncated = false;
  const piped = (request.body ?? new Blob([]).stream())
    .pipeTo(fixed.writable)
    .catch(() => {
      truncated = true;
    });
  try {
    const part = await send(fixed.readable);
    await piped;
    return part;
  } catch (error) {
    const cut = truncated;
    await piped;
    throw cut ? new ApiError("invalid_part_size", 400) : error;
  }
}

/** A repeated part number replaces the earlier upload while the transfer is uploading. */
async function uploadPart(
  request: Request,
  env: Env,
  transfer: TransferView,
  url: URL
): Promise<Response> {
  const number = Number(url.searchParams.get("partNumber"));
  const { size, uploadId } = uploading(transfer);
  const expected = expectedPart(size, number);
  if (Number(request.headers.get("Content-Length") ?? 0) !== expected) {
    throw new ApiError("invalid_part_size", 400);
  }
  const upload = env.BULK.resumeMultipartUpload(
    objectKey(transfer.id),
    uploadId
  );
  const part = await streamPart(
    request,
    expected,
    async (stream) => await upload.uploadPart(number, stream)
  );
  const saved = await transferBroker(env, transfer.id).recordTransferPart({
    transfer_id: transfer.id,
    part_number: number,
    etag: part.etag,
    bytes: expected,
  });
  if (saved !== "ok") {
    throw new ApiError(saved, 409);
  }
  return json({ partNumber: number, bytes: expected });
}

function hasEveryPart(size: number, parts: TransferPart[]): boolean {
  return (
    parts.length === partCount(size) &&
    parts.every(
      (part, index) =>
        part.part_number === index + 1 &&
        part.bytes === partLength(size, index + 1)
    )
  );
}

/**
 * The helper repeats `complete` when its reply is lost: a ready export
 * answers ready again, and one still joining parts asks it to try shortly.
 */
function repeatedExportCompletion(transfer: TransferView): Response {
  if (transfer.status === "ready") {
    return json({ transferId: transfer.id, status: "ready" });
  }
  if (transfer.status === "completing") {
    throw new ApiError("transfer_completing", 503);
  }
  throw new ApiError("transfer_not_uploading", 409);
}

/**
 * Joins the parts in R2. A finished export is ready to download; a finished
 * upload joins the computer's queue and its upload link stops working.
 */
async function completeUpload(
  env: Env,
  transfer: TransferView,
  origin: string
): Promise<Response> {
  if (transfer.direction === "export" && transfer.status !== "uploading") {
    return repeatedExportCompletion(transfer);
  }
  const { size, uploadId } = uploading(transfer);
  const broker = transferBroker(env, transfer.id);
  const parts = await broker.transferParts(transfer.id);
  if (!hasEveryPart(size, parts)) {
    throw new ApiError("missing_transfer_parts", 409);
  }
  if (!(await moveTransfer(env, transfer.id, "uploading", "completing"))) {
    throw new ApiError("transfer_completing", 503);
  }
  try {
    await env.BULK.resumeMultipartUpload(
      objectKey(transfer.id),
      uploadId
    ).complete(
      parts.map((part) => ({
        partNumber: part.part_number,
        etag: part.etag,
      }))
    );
    await authorizeTransfer(env, await transferFor(env, transfer.id));
    const moved =
      transfer.direction === "export"
        ? await moveTransfer(env, transfer.id, "completing", "ready")
        : await moveTransfer(env, transfer.id, "completing", "queued", {
            capability_hash: null,
          });
    if (!moved) {
      throw new ApiError("transfer_unavailable", 409);
    }
  } catch (error) {
    await cleanupTransfer(env, transfer, "failed", "completion_failed");
    throw error;
  }
  if (transfer.direction === "export") {
    return json({ transferId: transfer.id, status: "ready" });
  }
  await broker.startTransfers();
  const current = await transferStatus(env, transfer.id, origin);
  return json({
    transferId: current.transferId,
    status: current.status,
    queuePosition: current.queuePosition,
    waitingFor: current.waitingFor,
  });
}

function suffixRange(requested: number, size: number) {
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new ApiError("invalid_range", 416);
  }
  const length = Math.min(requested, size);
  return { offset: size - length, length };
}

function parseRange(
  value: string,
  size: number
): { offset: number; length: number } {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size === 0) {
    throw new ApiError("invalid_range", 416);
  }
  if (!match[1]) {
    return suffixRange(Number(match[2]), size);
  }
  const offset = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(offset) || offset >= size || end < offset) {
    throw new ApiError("invalid_range", 416);
  }
  return { offset, length: end - offset + 1 };
}

async function requestedRange(
  request: Request,
  env: Env,
  transfer: TransferView
) {
  const range = request.headers.get("Range");
  if (!range) {
    return;
  }
  const object = await env.BULK.head(objectKey(transfer.id));
  if (!object) {
    throw new ApiError("file_not_found", 404);
  }
  return parseRange(range, object.size);
}

async function download(
  request: Request,
  env: Env,
  transfer: TransferView
): Promise<Response> {
  const downloadable = transfer.direction === "export" ? "ready" : "delivering";
  if (transfer.status !== downloadable) {
    throw new ApiError("transfer_not_ready", 409);
  }
  const range = await requestedRange(request, env, transfer);
  const object = await env.BULK.get(
    objectKey(transfer.id),
    range ? { range } : undefined
  );
  if (!object) {
    throw new ApiError("file_not_found", 404);
  }
  return new Response(object.body, {
    status: range ? 206 : 200,
    headers: downloadHeaders(object, range),
  });
}

function downloadHeaders(
  object: R2ObjectBody,
  range: { offset: number; length: number } | undefined
): Headers {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Type":
      object.customMetadata?.mimeType ?? "application/octet-stream",
    "Content-Disposition": attachmentName(
      object.customMetadata?.filename ?? "hither-file"
    ),
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    ETag: object.httpEtag,
  });
  if (range) {
    const { offset, length } = range;
    headers.set(
      "Content-Range",
      `bytes ${offset}-${offset + length - 1}/${object.size}`
    );
    headers.set("Content-Length", String(length));
  } else {
    headers.set("Content-Length", String(object.size));
  }
  return headers;
}

// The helper reports a short code. Anything else is replaced, so a stored
// transfer error never carries a host path or free text.
const failureReport = z.object({
  error: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/)
    .optional()
    .catch(undefined),
});

async function failureReason(request: Request): Promise<string> {
  if (!request.body) {
    return "device_transfer_failed";
  }
  const report = failureReport.parse(await body(request));
  return report.error ?? "device_transfer_failed";
}

/**
 * The helper gave up on the transfer. A delivery that failed on the network
 * waits in the queue for another try, with its staged bytes kept; anything
 * else fails and releases its staging.
 */
async function reportFailure(
  request: Request,
  env: Env,
  transfer: TransferView
): Promise<Response> {
  const reason = await failureReason(request);
  if (
    transfer.direction === "upload" &&
    transientTransferFailures.has(reason) &&
    (await transferBroker(env, transfer.id).retryTransferDelivery(transfer.id))
  ) {
    return json({ status: "queued" });
  }
  await cleanupTransfer(env, transfer, "failed", reason);
  return json({ status: "failed" });
}

const exportStart = z.object({
  size: z.number(),
  filename: z.string().min(1).max(1024),
  mimeType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
});

async function initialize(
  request: Request,
  env: Env,
  transfer: TransferView
): Promise<Response> {
  if (transfer.direction !== "export") {
    throw new ApiError("export_transfer_required", 400);
  }
  const input = exportStart.parse(await body(request));
  const partSize = await initializeExport(env, transfer, input.size, {
    filename: input.filename,
    mimeType: input.mimeType,
  });
  return json({ partSize });
}

async function delivered(env: Env, transfer: TransferView): Promise<Response> {
  if (
    transfer.direction !== "upload" ||
    !(await moveTransfer(env, transfer.id, "delivering", "completed"))
  ) {
    throw new ApiError("transfer_not_delivering", 409);
  }
  await env.BULK.delete(objectKey(transfer.id));
  return json({ status: "completed" });
}

/** The helper's heartbeat: keeps its work from stalling and says whether to go on. */
async function heartbeat(env: Env, transfer: TransferView): Promise<Response> {
  const current = await transferBroker(env, transfer.id).touchTransfer(
    transfer.id
  );
  return json({ status: current?.status ?? "expired" });
}

async function callback(
  request: Request,
  env: Env,
  transfer: TransferView,
  url: URL
): Promise<Response> {
  const action = url.searchParams.get("action") ?? "";
  if (action === "initialize") {
    return await initialize(request, env, transfer);
  }
  if (action === "complete") {
    return await completeUpload(env, transfer, url.origin);
  }
  if (action === "check") {
    return await heartbeat(env, transfer);
  }
  if (action === "delivered") {
    return await delivered(env, transfer);
  }
  if (action === "fail") {
    return await reportFailure(request, env, transfer);
  }
  throw new ApiError("not_found", 404);
}

async function authorizeCapability(
  env: Env,
  transfer: TransferView,
  action: string,
  key: string
): Promise<void> {
  const keyHash = await hash(key);
  const allowed =
    action === "download" && transfer.direction === "export"
      ? await transferBroker(env, transfer.id).checkTransferLink(
          transfer.id,
          keyHash
        )
      : keyHash === transfer.capability_hash;
  if (!allowed) {
    throw new ApiError("unauthorized", 401);
  }
}

const agentParam = z.uuid();

/**
 * Part uploads skip the D1 policy round-trip once their HMAC signature proves
 * Hither minted the key; file-level actions recheck D1 before any DO lookup so
 * unknown device IDs can never instantiate persistent brokers.
 */
async function precheckBulkCaller(
  request: Request,
  env: Env,
  url: URL,
  id: string,
  agentId: string,
  key: string,
  action: string
) {
  if (request.method === "PUT" && action === "part" && env.BETTER_AUTH_SECRET) {
    const sig = url.searchParams.get("sig") ?? "";
    if (!(await verifyTransferKey(env, { id, agent_id: agentId }, key, sig))) {
      throw new ApiError("unauthorized", 401);
    }
    return null;
  }
  const handle = parseCallId(id)!;
  const { policy } = await activePolicy(env, { agentId }, handle.deviceId);
  return policy;
}

async function loadAuthorizedTransfer(
  request: Request,
  env: Env,
  url: URL,
  action: string
): Promise<TransferView> {
  const id = url.searchParams.get("transferId") ?? "";
  const agent = agentParam.safeParse(url.searchParams.get("agent") ?? "");
  const key = url.searchParams.get("key") ?? "";
  if (!transferHandle.safeParse(id).success || !agent.success) {
    throw new ApiError("transfer_not_found", 404);
  }
  const policy = await precheckBulkCaller(
    request,
    env,
    url,
    id,
    agent.data,
    key,
    action
  );
  const transfer = await transferFor(env, id);
  if (transfer.agent_id !== agent.data) {
    throw new ApiError("unauthorized", 401);
  }
  await authorizeCapability(env, transfer, action, key);
  if (policy) {
    await authorizeTransfer(env, transfer, policy);
  } else {
    checkTransferActive(transfer);
  }
  return transfer;
}

export async function bulkRoute(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? "";
  const transfer = await loadAuthorizedTransfer(request, env, url, action);
  if (request.method === "GET" && action === "download") {
    return await download(request, env, transfer);
  }
  if (request.method === "PUT" && action === "part") {
    return await uploadPart(request, env, transfer, url);
  }
  if (request.method === "POST") {
    return await callback(request, env, transfer, url);
  }
  throw new ApiError("method_not_allowed", 405);
}

function attachmentName(filename: string): string {
  const name = filename.replaceAll(/[\\/\r\n]/g, "_");
  const ascii = name.replaceAll(/[^a-zA-Z0-9._ -]/g, "_");
  const utf8 = encodeURIComponent(name).replaceAll(
    /[!'()*]/g,
    (character) => `%${character.codePointAt(0)!.toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
