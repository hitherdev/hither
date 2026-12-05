// Sending queued transfers to the helper. Runs inside the computer's broker,
// which owns the queue; each step reads D1 only for authorization.
import { ApiError } from "../../shared/api-error";
import type {
  AccessPolicy,
  Invocation,
  OperationReply as Reply,
} from "../../shared/protocol";
import {
  releaseTransferObject,
  transferEndpoint,
  transferOperation,
  transferPolicy,
} from "./status";
import type { Transfer, TransferStore } from "./store";

type Execute = (call: Invocation) => Promise<string>;

/** Replies that mean the helper never took the work. */
const notTaken = new Set([
  "device_offline",
  "device_busy",
  "helper_upgrade_required",
  "bulk_device_busy",
  "bulk_already_running",
]);

export type Dispatched = "sent" | "not_taken" | "ended";

/** What the helper needs to run a transfer: its private payload, not the agent's input. */
async function helperArgs(env: Env, transfer: Transfer, token: string) {
  const endpoint = await transferEndpoint(
    env,
    transfer.origin,
    transfer,
    token
  );
  return transfer.direction === "export"
    ? { transferId: transfer.id, path: transfer.path, endpoint }
    : {
        transferId: transfer.id,
        path: transfer.path,
        endpoint,
        size: transfer.size,
      };
}

async function failTransfer(
  env: Env,
  store: TransferStore,
  transfer: Transfer,
  error: string
): Promise<void> {
  store.end(transfer.id, "failed", error);
  await releaseTransferObject(env, transfer);
}

/**
 * Sends one claimed transfer to the helper with the key `token`. Work the
 * helper didn't take goes back to the queue; a refusal or a changed
 * connection fails it. An uncertain send stays on the computer, where helper
 * heartbeats or the stall deadline settle it.
 */
export async function dispatchTransfer(
  env: Env,
  store: TransferStore,
  transfer: Transfer,
  token: string,
  execute: Execute
): Promise<Dispatched> {
  const from = transfer.direction === "export" ? "pending" : "delivering";
  let policy: AccessPolicy;
  try {
    policy = await transferPolicy(env, transfer);
  } catch (error) {
    if (!(error instanceof ApiError)) {
      // D1 couldn't answer; nothing was sent.
      store.requeue(transfer.id, from);
      throw error;
    }
    await failTransfer(env, store, transfer, error.message);
    return "ended";
  }
  const reply = JSON.parse(
    await execute({
      id: crypto.randomUUID(),
      operation: transferOperation(transfer),
      args: await helperArgs(env, transfer, token),
      policy,
    })
  ) as Reply;
  const error = reply.error ?? "device_failed";
  if (reply.ok || error === "outcome_unknown") {
    return "sent";
  }
  if (notTaken.has(error)) {
    store.requeue(transfer.id, from);
    return "not_taken";
  }
  await failTransfer(env, store, transfer, error);
  return "ended";
}

/**
 * Asks an online helper whether it could write `size` bytes to `path`, before
 * the agent uploads anything. False when the computer can't answer now; the
 * helper checks again at delivery.
 */
export async function preflightUpload(
  broker: { executeOperation: (call: Invocation) => Promise<string> },
  policy: AccessPolicy,
  args: { path: string; size: number }
): Promise<boolean> {
  const reply = JSON.parse(
    await broker.executeOperation({
      id: crypto.randomUUID(),
      deadline: Date.now() + 30_000,
      operation: "bulk.upload",
      args,
      policy,
    })
  ) as Reply;
  if (reply.ok) {
    return true;
  }
  const error = reply.error ?? "device_failed";
  if (
    error !== "helper_upgrade_required" &&
    (notTaken.has(error) || error === "outcome_unknown")
  ) {
    return false;
  }
  throw new ApiError(error, 409);
}
