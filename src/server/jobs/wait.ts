import { ApiError } from "../../shared/api-error";
import { actorFor } from "../agents/authorization";
import type { Actor } from "../agents/authorization";
import { body, json } from "../http";
import { jobBroker, publicJob } from "./queue";
import { isActive } from "./store";
import type { JobView } from "./store";
import { restWaitMs, waitChunkMs, waitRetryMs } from "./timings";

/**
 * Waits for a job to finish or `timeoutMs` to pass. The broker wakes the wait
 * the moment the job's status becomes final, in chunks of at most 50 seconds.
 */
export async function waitForJob(
  env: Env,
  actor: Actor,
  input: unknown,
  signal: AbortSignal,
  timeoutMs = restWaitMs
) {
  const { jobId, broker } = jobBroker(env, input);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal.throwIfAborted();
    const remaining = Math.max(0, deadline - Date.now());
    let job: JobView | null;
    let interrupted = false;
    try {
      job = await broker.waitJob(
        jobId,
        actor.agentId,
        Math.min(remaining, waitChunkMs)
      );
    } catch {
      // The broker restarted or the call failed; its stored status still answers.
      interrupted = true;
      job = await broker.getJob(jobId, actor.agentId);
    }
    if (!job) {
      throw new ApiError("job_not_found", 404);
    }
    if (!isActive(job.status) || Date.now() >= deadline) {
      return await publicJob(env, job);
    }
    if (interrupted) {
      await pause(Math.min(waitRetryMs, deadline - Date.now()), signal);
    }
  }
}

async function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function waitJobRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(
    await waitForJob(
      env,
      await actorFor(request, env),
      await body(request),
      request.signal
    )
  );
}
