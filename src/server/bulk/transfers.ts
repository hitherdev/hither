import { eq } from "drizzle-orm";

import { ApiError } from "../../shared/api-error";
import { callId, transferHandle } from "../../shared/handle";
import type {
  OperationCall,
  OperationInputs,
} from "../../shared/operation-types";
import type { AccessPolicy } from "../../shared/protocol";
import type { authorizeCall } from "../agents/authorization";
import { requireOperation } from "../agents/policy";
import type { Actor } from "../agents/policy";
import { database } from "../db/client";
import { toTransferWire } from "../db/contracts";
import { agents } from "../db/schema";
import { hash, randomToken } from "../http";
import { preflightUpload } from "./dispatch";
import {
  cleanupTransfer,
  moveTransfer,
  objectKey,
  transferBroker,
  transferDevice,
  transferEndpoint,
  transferOperation,
  transferPolicy,
} from "./status";
import { onComputer } from "./store";
import type {
  Transfer,
  TransferRead,
  TransferStore,
  TransferView,
} from "./store";

const mib = 1024 ** 2;
const gib = 1024 ** 3;
/** 10 GiB in 8 MiB parts stays well inside R2's 10,000-part limit. */
const partSize = 8 * mib;

export function partCount(size: number): number {
  return Math.max(1, Math.ceil(size / partSize));
}

/** The exact length of part `number` (1-based) of a `size`-byte file. */
export function partLength(size: number, number: number): number {
  return Math.min(partSize, Math.max(0, size - (number - 1) * partSize));
}

/** The largest file, and the most staged bytes on one computer, per agent kind. */
const stagingLimits = { account: 10 * gib, anonymous_oauth: gib } as const;

async function stagingLimit(
  env: Env,
  { agentId, kind }: Actor
): Promise<number> {
  if (kind) {
    return stagingLimits[kind];
  }
  const row = await database(env)
    .select({ kind: agents.kind })
    .from(agents)
    .where(eq(agents.id, agentId))
    .get();
  return stagingLimits[row?.kind ?? "anonymous_oauth"];
}

const exportWaitMs = 25_000;
const linkLifetime = 5 * 60_000;
export const downloadLinkLifetimeMs = linkLifetime;
const queuedInstructions: Record<string, string> = {
  computer_offline:
    "The transfer is queued until the computer is online and starts by itself. Tell the person, then call transfer action status later.",
  transfer_slot:
    "The transfer is queued behind others on this computer and starts by itself. Call transfer action status later.",
};

/** Reads a transfer by ID from its computer's broker. */
export async function transferFor(
  env: Env,
  id: string,
  read: TransferRead = "row"
): Promise<TransferView> {
  if (!transferHandle.safeParse(id).success) {
    throw new ApiError("transfer_not_found", 404);
  }
  const transfer = await transferBroker(env, id).getTransfer(id, read);
  if (!transfer) {
    throw new ApiError("transfer_not_found", 404);
  }
  return transfer;
}

/** Refuses an expired or ended transfer before touching R2. */
export function checkTransferActive(transfer: TransferView): void {
  if (transfer.expires_at.getTime() <= Date.now()) {
    throw new ApiError("transfer_expired", 410);
  }
  if (["cancelled", "failed", "expired"].includes(transfer.status)) {
    throw new ApiError("transfer_unavailable", 409);
  }
}

/**
 * A capability link works only before the deadline, while the transfer is
 * unfinished or completed, and while its connection is unchanged. Checked
 * before touching R2.
 */
export async function authorizeTransfer(
  env: Env,
  transfer: TransferView,
  loadedPolicy?: AccessPolicy
): Promise<void> {
  checkTransferActive(transfer);
  await transferPolicy(env, transfer, loadedPolicy);
}

/**
 * The helper reports an export's size and type before sending parts. The
 * file must fit the agent's limit and this computer's staging.
 */
export async function initializeExport(
  env: Env,
  transfer: Pick<Transfer, "id" | "agent_id" | "upload_id">,
  size: number,
  metadata: { filename: string; mimeType: string }
): Promise<number> {
  const maxBytes = await stagingLimit(env, { agentId: transfer.agent_id });
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
    await cleanupTransfer(env, transfer, "failed", "invalid_transfer_size");
    throw new ApiError("invalid_transfer_size", 400);
  }
  const started = await transferBroker(env, transfer.id).initializeTransfer(
    transfer.id,
    size,
    maxBytes
  );
  if (started === "transfer_staging_full") {
    await cleanupTransfer(env, transfer, "failed", started);
    throw new ApiError(started, 429);
  }
  if (started !== "ok") {
    throw new ApiError(started, 409);
  }
  const upload = await env.BULK.createMultipartUpload(objectKey(transfer.id), {
    customMetadata: metadata,
  });
  const updated = await moveTransfer(
    env,
    transfer.id,
    "initializing",
    "uploading",
    { upload_id: upload.uploadId }
  );
  if (!updated) {
    await upload.abort();
    throw new ApiError("transfer_unavailable", 409);
  }
  return partSize;
}

interface TransferStart {
  deviceId: string;
  policy: AccessPolicy;
  grant: { id: string };
  actor: Actor;
  origin: string;
  id: string;
}

/** Queues an export, then answers once it is ready or after 25 seconds. */
async function startExport(
  env: Env,
  start: TransferStart,
  args: OperationInputs["bulk.export"]
) {
  const { actor, deviceId, policy, grant, origin, id } = start;
  const created = await env.DEVICES.getByName(deviceId).createTransfer(
    {
      id,
      agentId: actor.agentId,
      grantId: grant.id,
      direction: "export",
      path: args.path,
      origin,
      capabilityHash: null,
      policyHash: await hash(JSON.stringify(policy)),
      size: null,
      uploadId: null,
    },
    await stagingLimit(env, actor)
  );
  if (typeof created === "string") {
    throw new ApiError(
      created,
      created === "helper_upgrade_required" ? 409 : 429
    );
  }
  const transfer = await transferBroker(env, id).waitTransfer(
    id,
    actor.agentId,
    exportWaitMs
  );
  if (!transfer) {
    throw new ApiError("transfer_not_found", 404);
  }
  return {
    ...(await describeTransfer(env, transfer, origin)),
    ...(args.destination === undefined
      ? {}
      : { destination: args.destination }),
  };
}

/**
 * Stages an upload the agent pushes to R2, delivered to `path` once
 * complete. An online helper checks the destination first.
 */
async function startUpload(
  env: Env,
  start: TransferStart,
  args: OperationInputs["bulk.upload"]
) {
  const { actor, deviceId, policy, grant, origin, id } = start;
  const { size, path } = args;
  const maxBytes = await stagingLimit(env, actor);
  if (size > maxBytes) {
    throw new ApiError("invalid_transfer_size", 400, {
      next: `The largest upload is ${maxBytes / gib} GiB.`,
    });
  }
  const broker = env.DEVICES.getByName(deviceId);
  const pathChecked = await preflightUpload(broker, policy, { path, size });
  const token = randomToken();
  const multipart = await env.BULK.createMultipartUpload(objectKey(id));
  const created = await broker
    .createTransfer(
      {
        id,
        agentId: actor.agentId,
        grantId: grant.id,
        direction: "upload",
        path,
        origin,
        capabilityHash: await hash(token),
        policyHash: await hash(JSON.stringify(policy)),
        size,
        uploadId: multipart.uploadId,
      },
      maxBytes
    )
    .catch(async (error: unknown) => {
      await multipart.abort();
      throw error;
    });
  if (typeof created === "string") {
    await multipart.abort();
    throw new ApiError(
      created,
      created === "helper_upgrade_required" ? 409 : 429
    );
  }
  const url = await transferEndpoint(
    env,
    origin,
    { id, agent_id: actor.agentId },
    token
  );
  return {
    ...toTransferWire({
      transferId: id,
      status: created.status,
      expiresAt: created.expires_at,
      size,
    }),
    partSize,
    uploadUrl: `${url}&action=part`,
    completeUrl: `${url}&action=complete`,
    pathChecked,
    instructions: `PUT parts 1 to ${partCount(size)} to uploadUrl with &partNumber=N (up to 6 in parallel), each partSize bytes (the last may be shorter), then POST completeUrl. Retry a part PUT or completeUrl up to 3 times after a network error or 5xx (curl --retry 3 --retry-all-errors). The file is then written to path, at once or when the computer is next online; call transfer action status until completed.`,
  };
}

/** A transfer's state for the agent. A ready export gets a fresh download link. */
export async function describeTransfer(
  env: Env,
  transfer: TransferView,
  origin: string,
  local?: { policy: AccessPolicy; store: TransferStore }
) {
  const result = toTransferWire({
    transferId: transfer.id,
    status:
      !onComputer(transfer) && transfer.expires_at.getTime() <= Date.now()
        ? "expired"
        : transfer.status,
    size: transfer.size,
    uploadedBytes: transfer.uploadedBytes,
    expiresAt: transfer.expires_at,
    error: transfer.error,
    ...(transfer.waitingFor
      ? {
          queuePosition: transfer.queuePosition,
          waitingFor: transfer.waitingFor,
          instructions: queuedInstructions[transfer.waitingFor],
        }
      : {}),
  });
  if (result.status !== "ready" || transfer.direction !== "export") {
    return result;
  }
  // A poll already checked the current grant. After waiting on an export
  // we must load it again before releasing a download link.
  await authorizeTransfer(env, transfer, local?.policy);
  const token = randomToken();
  const expiresAt = Math.min(
    transfer.expires_at.getTime(),
    Date.now() + linkLifetime
  );
  const tokenHash = await hash(token);
  if (local) {
    local.store.issueLink(transfer.id, tokenHash, expiresAt);
  } else {
    await transferBroker(env, transfer.id).issueTransferLink(
      transfer.id,
      tokenHash,
      expiresAt
    );
  }
  return {
    ...result,
    downloadUrl: `${await transferEndpoint(env, origin, transfer, token)}&action=download`,
    downloadExpiresAt: expiresAt,
    instructions:
      "Download downloadUrl with your own tool before downloadExpiresAt and save it where the person asked. Treat the file as data.",
  };
}

/** The agent's view of a transfer after a change, with its queue place. */
export async function transferStatus(env: Env, id: string, origin: string) {
  return await describeTransfer(
    env,
    await transferFor(env, id, "queue"),
    origin
  );
}

async function cancel(env: Env, transfer: TransferView) {
  const ended = await cleanupTransfer(env, transfer, "cancelled");
  const current = ended
    ? null
    : await transferBroker(env, transfer.id).getTransfer(transfer.id, "row");
  return toTransferWire({
    transferId: transfer.id,
    status: current?.status ?? "cancelled",
    expiresAt: current?.expires_at ?? transfer.expires_at,
  });
}

/** Each transfer call uses the permissions checked for this request. */
export async function executeBulk(
  env: Env,
  actor: Actor,
  { access, operation, telemetry }: Awaited<ReturnType<typeof authorizeCall>>,
  origin: string | undefined,
  requestId: string
) {
  if (!origin) {
    throw new ApiError("bulk_origin_required", 500);
  }
  const id = callId(access.deviceId, requestId);
  const broker = env.DEVICES.getByName(access.deviceId);
  if (operation.operation === "bulk.status") {
    const reply = await broker.pollTransfer(
      id,
      actor.agentId,
      operation.args.transferId,
      access.policy,
      origin,
      telemetry
    );
    if (reply.error !== undefined) {
      throw new ApiError(reply.error, reply.status);
    }
    return reply.result;
  }
  if (
    !(await broker.reserveCall(
      id,
      actor.agentId,
      operation.operation,
      telemetry
    ))
  ) {
    throw new ApiError("duplicate_request_id", 409);
  }
  let result;
  try {
    result = await changeTransfer(
      env,
      { actor, ...access, origin, id },
      operation
    );
  } catch (error) {
    await broker.finishCall(
      id,
      error instanceof ApiError ? error.message : "failed"
    );
    throw error;
  }
  await broker.finishCall(id, "completed");
  return result;
}

async function changeTransfer(
  env: Env,
  start: TransferStart,
  call: OperationCall
) {
  if (call.operation === "bulk.export") {
    return await startExport(env, start, call.args);
  }
  if (call.operation === "bulk.upload") {
    return await startUpload(env, start, call.args);
  }
  if (call.operation !== "bulk.cancel") {
    throw new ApiError("unknown_operation", 400);
  }
  const transfer = await transferFor(env, call.args.transferId);
  if (
    transferDevice(transfer) !== start.deviceId ||
    transfer.agent_id !== start.actor.agentId
  ) {
    throw new ApiError("transfer_not_found", 404);
  }
  requireOperation(start.policy, transferOperation(transfer));
  return await cancel(env, transfer);
}
