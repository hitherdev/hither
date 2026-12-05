import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { callId } from "../../shared/handle";
import type { Resolution } from "../../shared/operation-types";
import type { OperationReply } from "../../shared/protocol";
import { actorFor, resolveDevice } from "../agents/access";
import type { Actor } from "../agents/access";
import { activePolicy } from "../agents/policy";
import { resolveCall } from "../calls";
import { body, json } from "../http";

const inputSchema = z
  .object({
    deviceId: z.uuid().optional(),
    requestId: z.string().min(1).max(100),
  })
  .strict();
export async function resolveOperation(
  env: Env,
  actor: Actor,
  input: unknown
): Promise<Resolution> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_resolution", 400);
  }
  const { deviceId, access } = await resolveDevice(
    env,
    actor,
    parsed.data.deviceId
  );
  const id = callId(deviceId, parsed.data.requestId);
  const { agentId } = actor;
  const { policy } = access ?? (await activePolicy(env, actor, deviceId));
  const broker = env.DEVICES.getByName(deviceId);
  const row = resolveCall(id, agentId, await broker.getCall(id));
  const reply = JSON.parse(
    await broker.executeOperation({
      id: crypto.randomUUID(),
      operation: "request.resolve",
      args: { requestId: id, operation: row?.operation },
      policy,
    })
  ) as OperationReply;
  if (!reply.ok) {
    return { state: "unknown", reason: "offline" };
  }
  const result = reply.result as Resolution;
  const recovered = recoveredReply(result);
  // Repeat resolutions of a settled request stay read-only. A job's status
  // belongs to the job, so only a direct call's row changes.
  if (
    recovered &&
    row?.kind === "direct" &&
    (row.status === "pending" || row.status === "outcome_unknown")
  ) {
    await broker.finishCall(id, replyStatus(recovered));
  }
  return result;
}
export async function resolveOperationRoute(
  request: Request,
  env: Env
): Promise<Response> {
  return json(
    await resolveOperation(
      env,
      await actorFor(request, env),
      await body(request)
    )
  );
}

/** The final reply a helper resolution recovered, or null when it has none. */
export function recoveredReply(result: Resolution): OperationReply | null {
  if (result.state === "refused_expired") {
    return { id: "", ok: false, error: "deadline_expired" };
  }
  if (result.state !== "finished" || !result.reply) {
    return null;
  }
  return result.reply;
}

function replyStatus(reply: OperationReply): string {
  return reply.ok ? "completed" : (reply.error ?? "failed");
}
