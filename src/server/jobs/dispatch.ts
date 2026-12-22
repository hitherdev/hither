// Job work that runs inside a computer's broker: delivery, replies,
// reconciliation and cleanup. Each step reads D1 only for authorization.
import { eq } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { capOutput } from "../../shared/cap-output";
import { parseCallId } from "../../shared/handle";
import type { Resolution } from "../../shared/operation-types";
import type { Invocation } from "../../shared/protocol";
import { authorizeCall } from "../agents/authorization";
import type { Actor, Reply } from "../agents/authorization";
import { activePolicy } from "../agents/policy";
import { connectionAtTime } from "../connections/state";
import { database } from "../db/client";
import { connections } from "../db/schema";
import { maxRequestBytes } from "../http";
import { recoveredReply } from "./resolution";
import { inlineResultBytes, resultKey } from "./store";
import type { Job, JobStore, StoredResult } from "./store";
import { terminalResultRetentionMs } from "./timings";

type Execute = (call: Invocation) => Promise<string>;
/** A null reply means the socket has already stored the job result. */
type ExecuteQueued = (call: Invocation) => Promise<string | null>;

/** Media results up to this size spill to R2; anything larger isn't kept. */
const maxSpilledResultBytes = 6_000_000;

function deviceOf(job: Job): string {
  const parsed = parseCallId(job.id);
  if (!parsed) {
    throw new ApiError("invalid_job", 400);
  }
  return parsed.deviceId;
}

export function queuedCallUndelivered(reply: Reply): boolean {
  return (
    !reply.ok &&
    (reply.error === "device_offline" ||
      reply.error === "device_busy" ||
      reply.error === "helper_upgrade_required")
  );
}

/**
 * Delivers queued jobs one at a time in submission order. Returns false when
 * the helper refused delivery, so the queue waits before trying again.
 */
export async function drainJobs(
  env: Env,
  store: JobStore,
  execute: ExecuteQueued
): Promise<boolean> {
  for (let job = store.nextQueued(); job; job = store.nextQueued()) {
    if (store.settleOverdue(job, Date.now())) {
      continue;
    }
    if (!(await dispatchJob(env, store, job, execute))) {
      return false;
    }
  }
  return true;
}

function jobArguments(job: Job): unknown {
  try {
    return JSON.parse(job.args!);
  } catch {
    throw new ApiError("invalid_job", 400);
  }
}

/** True to go on to the next job, false when nothing was delivered. */
async function dispatchJob(
  env: Env,
  store: JobStore,
  job: Job,
  execute: ExecuteQueued
): Promise<boolean> {
  try {
    return await deliverJob(env, store, job, execute);
  } catch (error) {
    if (!(error instanceof ApiError)) {
      // A database read can fail before the claim. Keep queued work intact;
      // only a claimed operation has an uncertain delivery outcome.
      return store.move(job.id, "running", "outcome_unknown", {
        error: "outcome_unknown",
      });
    }
    // A refusal before the claim fails the job; after the claim, the helper
    // may already have run it.
    const fields = { error: error.message };
    if (!store.move(job.id, "running", "outcome_unknown", fields)) {
      store.move(job.id, "queued", "failed", fields);
    }
    return true;
  }
}

async function deliverJob(
  env: Env,
  store: JobStore,
  job: Job,
  execute: ExecuteQueued
): Promise<boolean> {
  const actor: Actor = { agentId: job.agent_id };
  const authorized = await authorizeCall(env, actor, {
    deviceId: deviceOf(job),
    operation: job.operation,
    args: jobArguments(job),
  });
  if (authorized.grant.id !== job.grant_id) {
    throw new ApiError("permission_required", 403);
  }
  const now = Date.now();
  if (!store.claim(job.id, now)) {
    return true;
  }
  if (now >= (authorized.grant.expires_at ?? Infinity)) {
    store.move(job.id, "running", "expired", { error: "job_expired" });
    return true;
  }
  const reply = await executeQueuedCall(job, authorized, execute);
  if (reply === null) {
    return true;
  }
  if (queuedCallUndelivered(reply)) {
    // These broker replies mean no delivery was attempted. An uncertain send is never retried.
    store.move(job.id, "running", "queued", {
      dispatched_at: null,
      args: job.args,
    });
    return false;
  }
  if (job.operation === "shell.exec" && reply.error === "outcome_unknown") {
    // The command keeps running; its reply comes on a later socket.
    return true;
  }
  await settleJob(env, store, job.id, reply);
  return true;
}

async function executeQueuedCall(
  job: Job,
  { operation, policy }: Awaited<ReturnType<typeof authorizeCall>>,
  execute: ExecuteQueued
): Promise<Reply | null> {
  const encoded = await execute({
    id: job.id,
    ...operation,
    policy,
    deadline: job.expires_at.getTime(),
    queuedTerminal: operation.operation === "shell.exec",
  });
  return encoded === null ? null : (JSON.parse(encoded) as Reply);
}

/** A queued command whose connection ended reports that instead of its output. */
async function terminalConnectionReply(
  env: Env,
  job: Job,
  reply: Reply
): Promise<Reply> {
  if (job.operation !== "shell.exec") {
    return reply;
  }
  const row = await database(env)
    .select()
    .from(connections)
    .where(eq(connections.id, job.grant_id))
    .get();
  const connection = row ? connectionAtTime(row) : null;
  if (connection?.status === "active") {
    return reply;
  }
  return {
    id: reply.id,
    ok: false,
    error: `connection_${connection?.ended_reason ?? "revoked"}`,
  };
}

async function encodeResult(
  env: Env,
  job: Job,
  reply: Reply
): Promise<StoredResult> {
  const encoded = JSON.stringify(
    job.operation === "shell.exec" ? capOutput(reply, maxRequestBytes) : reply
  );
  const size = new TextEncoder().encode(encoded).byteLength;
  if (size <= inlineResultBytes) {
    return { reply: encoded, inR2: false };
  }
  if (size > maxSpilledResultBytes) {
    const tooLarge = { id: job.id, ok: false, error: "job_result_too_large" };
    return { reply: JSON.stringify(tooLarge), inR2: false };
  }
  // Past SQLite's row limit. Loaded only after the owner check.
  await env.BULK.put(resultKey(job.id), encoded);
  return { reply: null, inR2: true };
}

function finalStatus(job: Job, reply: Reply) {
  const terminal = z
    .object({ status: z.enum(["killed", "lost"]) })
    .safeParse(
      job.operation === "shell.exec" && reply.ok ? reply.result : null
    );
  if (terminal.success) {
    return {
      status: "failed" as const,
      error: `terminal_${terminal.data.status}`,
    };
  }
  if (reply.ok) {
    return { status: "completed" as const, error: null };
  }
  return {
    status:
      reply.error === "outcome_unknown"
        ? ("outcome_unknown" as const)
        : ("failed" as const),
    error: reply.error ?? null,
  };
}

/** Settlements in progress, per broker store and job ID. */
const settling = new WeakMap<JobStore, Map<string, Promise<boolean>>>();

/**
 * The one way a reply settles a running job. Overlapping replies share the
 * first settlement, so a spilled result is written once and never deleted by
 * a duplicate. True when the job settled.
 */
export async function settleJob(
  env: Env,
  store: JobStore,
  id: string,
  reply: Reply
): Promise<boolean> {
  let inFlight = settling.get(store);
  if (!inFlight) {
    inFlight = new Map();
    settling.set(store, inFlight);
  }
  const current = inFlight.get(id);
  if (current) {
    return await current;
  }
  const work = settleOnce(env, store, id, reply);
  inFlight.set(id, work);
  try {
    return await work;
  } finally {
    inFlight.delete(id);
  }
}

async function settleOnce(
  env: Env,
  store: JobStore,
  id: string,
  reply: Reply
): Promise<boolean> {
  const job = store.get(id);
  if (job?.status !== "running") {
    return false;
  }
  const finalReply = await terminalConnectionReply(env, job, reply);
  const result = await encodeResult(env, job, finalReply);
  const stored = result.reply
    ? (JSON.parse(result.reply) as Reply)
    : finalReply;
  const { status, error } = finalStatus(job, stored);
  const moved = store.move(id, "running", status, { error }, { result });
  if (!moved && result.inR2) {
    // Something else settled the job meanwhile (a deadline, a revoked
    // connection), never with a spilled result: this object is ours alone.
    await env.BULK.delete(resultKey(id));
  }
  return moved;
}

/** Fails a queued command whose connection ended. True when it did. */
async function endTerminalJob(
  env: Env,
  store: JobStore,
  job: Job
): Promise<boolean> {
  const reply = await terminalConnectionReply(env, job, {
    id: job.id,
    ok: true,
  });
  if (reply.ok) {
    return false;
  }
  store.move(job.id, "running", "failed", { error: reply.error });
  return true;
}

/** Rechecks the connections of queued commands nothing has heard from lately. */
export async function checkTerminalJobs(
  env: Env,
  store: JobStore,
  now: number
): Promise<void> {
  for (const job of store.terminalsDue(now)) {
    if (!(await endTerminalJob(env, store, job))) {
      store.move(job.id, "running", "running");
    }
  }
}

/**
 * After a reconnect, asks the helper about every job dispatched on an earlier
 * socket, without ever delivering one again. Returns how many it asked about.
 */
export async function reconcileJobs(
  env: Env,
  store: JobStore,
  execute: Execute,
  connectedAt: number
): Promise<number> {
  const earlier = store.dispatchedBefore(connectedAt);
  for (const job of earlier) {
    try {
      await reconcileJob(env, store, job, execute, connectedAt);
    } catch (error) {
      console.error("job_reconciliation_failed", job.id, error);
    }
  }
  return earlier.length;
}

async function reconcileJob(
  env: Env,
  store: JobStore,
  job: Job,
  execute: Execute,
  connectedAt: number
): Promise<void> {
  const terminal = job.operation === "shell.exec";
  if (terminal && (await endTerminalJob(env, store, job))) {
    return;
  }
  const actor = { agentId: job.agent_id };
  const { policy } = await activePolicy(env, actor, deviceOf(job));
  const reply = JSON.parse(
    await execute({
      id: crypto.randomUUID(),
      operation: "request.resolve",
      args: { requestId: job.id, operation: job.operation },
      policy,
    })
  ) as Reply;
  if (!reply.ok) {
    return;
  }
  const result = reply.result as Resolution;
  const recovered = recoveredReply(result);
  if (recovered) {
    await settleJob(env, store, job.id, { ...recovered, id: job.id });
  } else if (terminal) {
    // The receipt is written before work begins, so no record means it never
    // started only while the helper's 24-hour journal could still hold it.
    if (result.state === "unknown" && result.reason === "not_found") {
      const withinJournal =
        job.dispatched_at !== null &&
        connectedAt - job.dispatched_at.getTime() < terminalResultRetentionMs;
      if (withinJournal) {
        store.move(job.id, "running", "failed", {
          error: "terminal_not_delivered",
        });
      } else {
        store.move(job.id, "running", "outcome_unknown", {
          error: "outcome_unknown",
        });
      }
    }
  } else {
    // Other replies go to the socket that sent the call, which is gone.
    store.move(job.id, "running", "outcome_unknown", {
      error: "outcome_unknown",
    });
  }
}

/** Deletes up to 100 finished jobs past retention, R2 results first. */
export async function pruneJobs(
  env: Env,
  store: JobStore,
  now: number
): Promise<void> {
  for (const job of store.expired(now)) {
    if (job.inR2) {
      await env.BULK.delete(resultKey(job.id));
    }
    store.forget(job.id, now);
  }
}

/** Removes every R2 result for a computer whose jobs are being cleared. */
export async function deleteStoredResults(
  env: Env,
  deviceId: string
): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.BULK.list({
      prefix: resultKey(`${deviceId}.`),
      cursor,
    });
    if (page.objects.length) {
      await env.BULK.delete(page.objects.map((object) => object.key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
