import { ApiError } from "../../shared/api-error";
import { parseCallId } from "../../shared/handle";
import type { AccessPolicy } from "../../shared/protocol";
import { activePolicy, requireOperation } from "../agents/policy";
import { hash } from "../http";
import { isFinal, onComputer } from "./store";
import type {
  MovableStatus,
  Transfer,
  TransferEnd,
  TransferFields,
  TransferStore,
  transferMoves,
} from "./store";

/** A transfer's staged object. Every key for one computer shares `bulk/<deviceId>/`. */
export function objectKey(transferId: string): string {
  const handle = parseCallId(transferId);
  if (!handle) {
    throw new ApiError("transfer_not_found", 404);
  }
  return `bulk/${handle.deviceId}/${handle.requestId}`;
}

/** The broker of the computer a transfer belongs to; its ID names it. */
export function transferBroker(env: Env, transferId: string) {
  const handle = parseCallId(transferId);
  if (!handle) {
    throw new ApiError("transfer_not_found", 404);
  }
  return env.DEVICES.getByName(handle.deviceId);
}

export function transferDevice(transfer: Pick<Transfer, "id">): string {
  return parseCallId(transfer.id)!.deviceId;
}

export function transferOperation(transfer: Pick<Transfer, "direction">) {
  return transfer.direction === "export" ? "bulk.export" : "bulk.upload";
}

type SigningEnv = Pick<Env, "BETTER_AUTH_SECRET">;
const signingKeys = new Map<string, Promise<CryptoKey>>();

async function transferSigningKey(secret: string): Promise<CryptoKey> {
  let key = signingKeys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
    signingKeys.set(secret, key);
  }
  return await key;
}

function transferSignaturePayload(
  transfer: Pick<Transfer, "id" | "agent_id">,
  token: string
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    `hither-bulk/key\n${transfer.id}\n${transfer.agent_id}\n${token}`
  );
}

async function signTransferKey(
  env: SigningEnv,
  transfer: Pick<Transfer, "id" | "agent_id">,
  token: string
): Promise<string | null> {
  if (!env.BETTER_AUTH_SECRET) {
    return null;
  }
  const mac = await crypto.subtle.sign(
    "HMAC",
    await transferSigningKey(env.BETTER_AUTH_SECRET),
    transferSignaturePayload(transfer, token)
  );
  return [...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Verifies the HMAC binding a capability key to its transfer and agent. */
export async function verifyTransferKey(
  env: SigningEnv,
  transfer: Pick<Transfer, "id" | "agent_id">,
  token: string,
  sig: string
): Promise<boolean> {
  if (!env.BETTER_AUTH_SECRET || !/^[a-f0-9]{64}$/.test(sig)) {
    return false;
  }
  const mac = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    mac[i] = Number.parseInt(sig.slice(i * 2, i * 2 + 2), 16);
  }
  return await crypto.subtle.verify(
    "HMAC",
    await transferSigningKey(env.BETTER_AUTH_SECRET),
    mac,
    transferSignaturePayload(transfer, token)
  );
}

/** The `/api/bulk` endpoint whose `key` acts on one transfer. */
export async function transferEndpoint(
  env: SigningEnv,
  origin: string,
  transfer: Pick<Transfer, "id" | "agent_id">,
  token: string
): Promise<string> {
  const url = new URL("/api/bulk", origin);
  url.searchParams.set("transferId", transfer.id);
  url.searchParams.set("agent", transfer.agent_id);
  url.searchParams.set("key", token);
  const sig = await signTransferKey(env, transfer, token);
  if (sig) {
    url.searchParams.set("sig", sig);
  }
  return url.toString();
}

/**
 * A transfer works only while the agent's connection is active and its
 * permissions are unchanged since the transfer started, like queued jobs.
 * Returns the policy the helper runs it under.
 */
export async function transferPolicy(
  env: Env,
  transfer: Pick<Transfer, "id" | "agent_id" | "direction" | "policy_hash">,
  loadedPolicy?: AccessPolicy
): Promise<AccessPolicy> {
  const policy =
    loadedPolicy ??
    (
      await activePolicy(
        env,
        { agentId: transfer.agent_id },
        transferDevice(transfer)
      )
    ).policy;
  requireOperation(policy, transferOperation(transfer));
  if (transfer.policy_hash !== (await hash(JSON.stringify(policy)))) {
    throw new ApiError("transfer_permissions_changed", 403);
  }
  return policy;
}

/** Moves a transfer only from `from`; returns false when another request moved it first. */
export async function moveTransfer<From extends MovableStatus>(
  env: Env,
  id: string,
  from: From,
  to: (typeof transferMoves)[From][number],
  fields: TransferFields = {}
): Promise<boolean> {
  return await transferBroker(env, id).moveTransfer(id, from, to, fields);
}

/**
 * Ends the transfer unless it already finished, then releases its storage
 * either way. Returns whether this call ended it.
 */
export async function cleanupTransfer(
  env: Env,
  transfer: Pick<Transfer, "id" | "upload_id">,
  status: TransferEnd,
  error: string | null = null
): Promise<boolean> {
  const ended = await transferBroker(env, transfer.id).endTransfer(
    transfer.id,
    status,
    error
  );
  await releaseTransferObject(env, transfer);
  return ended;
}

export async function releaseTransferObject(
  env: Env,
  transfer: Pick<Transfer, "id" | "upload_id">
): Promise<void> {
  const key = objectKey(transfer.id);
  if (transfer.upload_id) {
    try {
      await env.BULK.resumeMultipartUpload(key, transfer.upload_id).abort();
    } catch (error_) {
      // R2 can report a missing upload after completion or a previous abort.
      const message = error_ instanceof Error ? error_.message : "";
      if (
        !/10024|does not exist|already.*(?:completed|aborted)/i.test(message)
      ) {
        throw error_;
      }
    }
  }
  await env.BULK.delete(key);
}

/**
 * What a passed deadline means. A delivery that stalled goes back to the
 * queue, since its bytes are still staged and the helper writes atomically.
 * A stalled export fails. Anything else unfinished expires. Each releases
 * its staging; a finished row is then deleted.
 */
async function settleDeadline(
  env: Env,
  store: TransferStore,
  transfer: Transfer,
  now: number
): Promise<void> {
  if (isFinal(transfer.status)) {
    await releaseTransferObject(env, transfer);
    store.remove(transfer.id);
    return;
  }
  if (
    transfer.status === "delivering" &&
    store.retryDelivery(transfer.id, now)
  ) {
    return;
  }
  const stalled = onComputer(transfer);
  store.end(
    transfer.id,
    stalled ? "failed" : "expired",
    stalled ? "transfer_stalled" : null,
    now
  );
  await releaseTransferObject(env, transfer);
}

/**
 * Runs in the broker's alarm for every transfer at its deadline. A release
 * that fails leaves the row for a later alarm.
 */
export async function expireTransfers(
  env: Env,
  store: TransferStore,
  now: number
): Promise<void> {
  store.pruneLinks(now);
  for (const transfer of store.expired(now)) {
    await settleDeadline(env, store, transfer, now);
  }
}

/** Computer removal: aborts open uploads, then deletes every staged object. */
export async function releaseComputerTransfers(
  env: Env,
  deviceId: string,
  withUploads: Pick<Transfer, "id" | "upload_id">[]
): Promise<void> {
  for (const transfer of withUploads) {
    await releaseTransferObject(env, transfer);
  }
  let cursor: string | undefined;
  do {
    const page = await env.BULK.list({ prefix: `bulk/${deviceId}/`, cursor });
    if (page.objects.length) {
      await env.BULK.delete(page.objects.map((object) => object.key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
