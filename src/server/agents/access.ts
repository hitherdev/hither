import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { callId } from "../../shared/handle";
import type { OperationReply as Reply } from "../../shared/protocol";
import { recordRefusal } from "../analytics/operations";
import { executeBulk } from "../bulk/transfers";
import { body, json } from "../http";
import { adoptedCallReply, jobAfterUncertainCall } from "../jobs/queue";
import { actorFor, authorizeCall, resolveCallDevice } from "./authorization";
import type { Actor, DeviceRoute } from "./authorization";

const invocationInput = z
  .object({
    deviceId: z.uuid().optional(),
    operation: z.string(),
    args: z.unknown().optional(),
    requestId: z.string().min(1).max(100).regex(/^\S+$/),
    deadlineInMs: z.number().int().min(1000).max(55_000).optional(),
  })
  .strict();

export async function invoke(
  env: Env,
  actor: Actor,
  input: unknown,
  origin?: string,
  route?: DeviceRoute
): Promise<Reply> {
  const parsed = invocationInput.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("invalid_invocation", 400);
  }
  const { call, authorized } = await authorizeInvocation(
    env,
    actor,
    parsed.data,
    route
  );
  const { agentId, operation, policy, grant, telemetry } = authorized;
  const { deviceId, requestId, deadline } = call;
  if (operation.operation.startsWith("bulk.")) {
    const result = await executeBulk(env, actor, authorized, origin, requestId);
    return { id: requestId, ok: true, result };
  }

  const broker = env.DEVICES.getByName(deviceId);
  if (
    ["shell.read", "shell.status", "shell.list"].includes(operation.operation)
  ) {
    // These reads skip admission. A fresh key prevents two callers that
    // chose the same request ID from receiving each other's output.
    const reply = JSON.parse(
      await broker.executeOperation({
        id: crypto.randomUUID(),
        deadline,
        ...operation,
        policy,
      })
    ) as Reply;
    return { ...reply, id: requestId };
  }

  const id = callId(deviceId, requestId);
  const invocation = { id, deadline, ...operation, policy };
  const terminal = operation.operation.startsWith("shell.");
  try {
    const encoded = terminal
      ? await broker.executeLogged(invocation, agentId, telemetry)
      : await broker.runCall(invocation, {
          agentId,
          grantId: grant.id,
          grantExpiresAt: grant.expires_at,
          telemetry,
        });
    const reply = JSON.parse(encoded) as Reply;
    return { ...reply, id: requestId };
  } catch (error) {
    // The machine may have acted before the broker's reply was lost.
    // Only non-terminal calls can become jobs. Never dispatch again.
    if (error instanceof ApiError) {
      throw error;
    }
    const unknown = new ApiError("outcome_unknown", 409, {
      requestId,
      deviceId,
    });
    if (terminal) {
      throw unknown;
    }
    const job = await jobAfterUncertainCall(unknown, broker, id, agentId);
    return { ...adoptedCallReply(job), id: requestId };
  }
}

/** Routes and authorizes a call, recording a refusal before it reaches the computer. */
async function authorizeInvocation(
  env: Env,
  actor: Actor,
  input: z.infer<typeof invocationInput>,
  route?: DeviceRoute
) {
  try {
    const call = {
      ...input,
      ...(route ?? (await resolveCallDevice(env, actor, input))),
      deadline: Date.now() + (input.deadlineInMs ?? 30_000),
    };
    if (
      call.operation.startsWith("bulk.") &&
      !z.uuid().safeParse(call.requestId).success
    ) {
      throw new ApiError("bulk_request_id_must_be_uuid", 400);
    }
    return { call, authorized: await authorizeCall(env, actor, call) };
  } catch (error) {
    recordRefusal(
      env,
      actor,
      { operation: input.operation, mode: "direct" },
      error
    );
    throw error;
  }
}

export async function invokeRoute(
  request: Request,
  env: Env
): Promise<Response> {
  const actor = await actorFor(request, env);
  const reply = await invoke(
    env,
    actor,
    await body(request),
    new URL(request.url).origin
  );
  return json(reply, reply.ok ? 200 : 409);
}

export {
  actorFor,
  listDevices,
  resolveCallDevice,
  resolveDevice,
  listOperations,
  listDevicesRoute,
  listOperationsRoute,
  emailSetupLinkRoute,
} from "./authorization";
export type { Actor, Reply } from "./authorization";
