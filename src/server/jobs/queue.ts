// Worker side of jobs: authorize, then ask the computer's broker, which owns
// every job in its SQLite. A job handle names its computer, so no lookup.
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { callHandle, callId, parseCallId } from "../../shared/handle";
import type { OperationReply } from "../../shared/protocol";
import {
  actorFor,
  authorizeCall,
  resolveCallDevice,
} from "../agents/authorization";
import type { Actor } from "../agents/authorization";
import { recordRefusal } from "../analytics/operations";
import { database } from "../db/client";
import { toJobWire, toQueuedJobWire } from "../db/contracts";
import { connections } from "../db/schema";
import { body, json, maxRequestBytes } from "../http";
import { waitDeadline, waitFields } from "./deadline";
import { jobHandleReply } from "./handle";
import { resultKey } from "./store";
import type { JobSummary, JobView } from "./store";

const inputSchema = z
  .object({
    deviceId: z.uuid().optional(),
    operation: z.string(),
    args: z.unknown().optional(),
    requestId: z.uuid(),
    ...waitFields,
  })
  .strict();
export const jobInput = z.object({ jobId: callHandle }).strict();

type Broker = ReturnType<WorkerEnv["DEVICES"]["getByName"]>;

function encode(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > maxRequestBytes) {
    throw new ApiError("job_payload_too_large", 413);
  }
  return encoded;
}

/**
 * A Worker-to-broker call can fail after the broker committed. Ask once
 * whether the job exists: if it does, the work is accepted and has a handle;
 * if it doesn't (or the broker can't say), the original failure stands.
 */
export async function jobAfterUncertainCall(
  error: unknown,
  broker: Broker,
  id: string,
  agentId: string
): Promise<JobView> {
  let job: JobView | null = null;
  try {
    job = await broker.getJob(id, agentId);
  } catch {
    // The broker can't say either; report the call's own failure.
  }
  if (!job) {
    throw error;
  }
  return job;
}

export async function queueJob(
  env: Env,
  actor: Actor,
  input: unknown,
  origin?: string
) {
  const now = Date.now();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_job", 400);
  }
  if (parsed.data.operation.startsWith("bulk.")) {
    // A transfer queues on its own while the computer is offline or busy.
    throw new ApiError("transfer_not_queueable", 400, {
      next: "Call transfer directly; it waits for the computer by itself.",
    });
  }
  const { call, authorized } = await authorizeJob(env, actor, parsed.data);
  const { deviceId } = call;
  const { agentId, operation, grant, telemetry } = authorized;
  const id = callId(deviceId, call.requestId);
  const expiresAt = Math.min(
    waitDeadline(call, now),
    grant.expires_at ?? Infinity
  );
  const broker = env.DEVICES.getByName(deviceId);
  const queued = await broker
    .queueJob({
      id,
      agentId,
      grantId: grant.id,
      operation: operation.operation,
      args: encode(operation.args),
      expiresAt,
      origin: origin ?? null,
      telemetry,
    })
    .catch(async (error: unknown) => {
      await jobAfterUncertainCall(error, broker, id, agentId);
      return { admission: "queued" as const, online: false };
    });
  if (queued.admission === "duplicate") {
    throw new ApiError("duplicate_request_id", 409);
  }
  if (queued.admission !== "queued") {
    throw new ApiError(queued.admission, 429);
  }
  return toQueuedJobWire({
    jobId: id,
    status: "queued",
    computerState: queued.online ? "online" : "offline",
    expiresAt: new Date(expiresAt),
    instructions:
      "Tell the person the work is waiting until waitUntil. Call jobs with action wait and jobId for the result.",
  });
}

/** Routes and authorizes a job, recording a refusal before it is queued. */
async function authorizeJob(
  env: Env,
  actor: Actor,
  input: z.infer<typeof inputSchema>
) {
  try {
    const call = {
      ...input,
      ...(await resolveCallDevice(env, actor, input)),
    };
    return { call, authorized: await authorizeCall(env, actor, call) };
  } catch (error) {
    recordRefusal(
      env,
      actor,
      { operation: input.operation, mode: "queued" },
      error
    );
    throw error;
  }
}

/** The running reply for a call whose broker answer was lost after it became a job. */
export function adoptedCallReply(job: JobView): OperationReply {
  return jobHandleReply(job.id, job.progress);
}

async function loadJobReply(
  env: Env,
  job: JobView
): Promise<OperationReply | null> {
  if (!job.inR2) {
    return job.reply === null
      ? null
      : (JSON.parse(job.reply) as OperationReply);
  }
  const object = await env.BULK.get(resultKey(job.id));
  if (!object) {
    throw new ApiError("job_result_unavailable", 409);
  }
  return JSON.parse(await object.text()) as OperationReply;
}

function toPublicJob(job: JobSummary, reply: OperationReply | null) {
  return toJobWire({
    jobId: job.id,
    deviceId: parseCallId(job.id)?.deviceId,
    operation: job.operation,
    status:
      job.status === "running" && job.progress?.status === "waiting_on_person"
        ? ("waiting_on_person" as const)
        : job.status,
    progress: job.status === "running" ? job.progress : undefined,
    submittedAt: job.submittedAt,
    updatedAt: job.updatedAt,
    expiresAt: job.expiresAt,
    reply: reply ?? undefined,
    error: job.error ?? undefined,
  });
}

export async function publicJob(env: Env, job: JobView) {
  return toPublicJob(job, await loadJobReply(env, job));
}

export type PublicJob = Awaited<ReturnType<typeof publicJob>>;

/** The broker for a job handle. The broker checks the job is the agent's. */
export function jobBroker(env: Env, input: unknown) {
  const parsed = jobInput.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_job", 400);
  }
  const { jobId } = parsed.data;
  return {
    jobId,
    broker: env.DEVICES.getByName(parseCallId(jobId)!.deviceId),
  };
}

async function readJob(
  env: Env,
  actor: Actor,
  input: unknown,
  includeReply: boolean
) {
  const { jobId, broker } = jobBroker(env, input);
  const job = await broker.getJob(jobId, actor.agentId, includeReply);
  if (!job) {
    throw new ApiError("job_not_found", 404);
  }
  return job;
}

export async function inspectJob(env: Env, actor: Actor, input: unknown) {
  return await publicJob(env, await readJob(env, actor, input, true));
}

export async function inspectJobStatus(env: Env, actor: Actor, input: unknown) {
  return toPublicJob(await readJob(env, actor, input, false), null);
}

export async function cancelJob(env: Env, actor: Actor, input: unknown) {
  const { jobId, broker } = jobBroker(env, input);
  const outcome = await broker.cancelJob(jobId, actor.agentId);
  if (!outcome) {
    throw new ApiError("job_not_found", 404);
  }
  return {
    ...(await publicJob(env, outcome.job)),
    cancelled: outcome.cancelled,
  };
}

/** The agent's recent jobs on every computer it can currently use. */
export async function listJobs(env: Env, actor: Actor) {
  const rows = await database(env)
    .selectDistinct({ deviceId: connections.device_id })
    .from(connections)
    .where(
      and(
        eq(connections.agent_id, actor.agentId),
        eq(connections.status, "active"),
        isNotNull(connections.device_id)
      )
    )
    .limit(100);
  const groups = await Promise.all(
    rows.map(async ({ deviceId }) =>
      deviceId
        ? await env.DEVICES.getByName(deviceId).listJobs(actor.agentId)
        : []
    )
  );
  return groups
    .flat()
    .toSorted((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime())
    .slice(0, 100)
    .map((job) => toPublicJob(job, null));
}

export async function queueRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(
    await queueJob(
      env,
      await actorFor(request, env),
      await body(request),
      new URL(request.url).origin
    ),
    202
  );
}
export async function jobRoute(request: Request, env: Env): Promise<Response> {
  const actor = await actorFor(request, env);
  const input = await body(request);
  return json(
    new URL(request.url).pathname.endsWith("/cancel")
      ? await cancelJob(env, actor, input)
      : await inspectJob(env, actor, input)
  );
}
