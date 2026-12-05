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
  const id = callId(call.deviceId, call.requestId);
  const broker = env.DEVICES.getByName(call.deviceId);
  if (
    !operation.operation.startsWith("shell.") &&
    !operation.operation.startsWith("bulk.")
  ) {
    const reply = await broker
      .runCall(
        { id, deadline: call.deadline, ...operation, policy },
        {
          agentId,
          grantId: grant.id,
          grantExpiresAt: grant.expires_at,
          telemetry,
        }
      )
      .then((encoded) => JSON.parse(encoded) as Reply)
      .catch(async (error: unknown) =>
        adoptedCallReply(
          await jobAfterUncertainCall(error, broker, id, agentId)
        )
      );
    return { ...reply, id: call.requestId };
  }
  if (
    ["shell.read", "shell.status", "shell.list"].includes(operation.operation)
  ) {
    // Idempotent reads skip call-log admission, so the broker key must
    // never be the caller's ID: another caller could reuse it and receive this
    // reply.
    const reply = JSON.parse(
      await broker.executeOperation({
        id: crypto.randomUUID(),
        deadline: call.deadline,
        ...operation,
        policy,
      })
    ) as Reply;
    return { ...reply, id: call.requestId };
  }
  return await executeAuthorizedCall(env, actor, call, authorized, origin);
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

async function executeAuthorizedCall(
  env: Env,
  actor: Actor,
  call: z.infer<typeof invocationInput> & {
    deviceId: string;
    deadline: number;
  },
  {
    agentId,
    operation,
    policy,
    telemetry,
  }: Awaited<ReturnType<typeof authorizeCall>>,
  origin?: string
): Promise<Reply> {
  const broker = env.DEVICES.getByName(call.deviceId);
  const id = callId(call.deviceId, call.requestId);
  const bulk = operation.operation.startsWith("bulk.");
  if (
    bulk &&
    !(await broker.reserveCall(id, agentId, operation.operation, telemetry))
  ) {
    throw new ApiError("duplicate_request_id", 409);
  }
  try {
    const reply = bulk
      ? {
          id: call.requestId,
          ok: true,
          result: await executeBulk(
            env,
            actor,
            call.deviceId,
            operation.operation,
            operation.args,
            origin,
            call.requestId
          ),
        }
      : {
          ...(JSON.parse(
            await broker.executeLogged(
              { id, deadline: call.deadline, ...operation, policy },
              agentId,
              telemetry
            )
          ) as Reply),
          id: call.requestId,
        };
    if (reply.error === "duplicate_request_id") {
      throw new ApiError("duplicate_request_id", 409);
    }
    if (bulk) {
      await broker.finishCall(id, replyStatus(reply));
    }
    return reply;
  } catch (error) {
    if (bulk) {
      await broker.finishCall(id, errorStatus(error));
    }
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

function replyStatus(reply: Reply): string {
  return reply.ok ? "completed" : (reply.error ?? "failed");
}
function errorStatus(error: unknown): string {
  return error instanceof ApiError ? error.message : "failed";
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
