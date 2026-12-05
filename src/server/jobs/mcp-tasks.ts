/* oxlint-disable typescript/no-deprecated -- Explicit legacy task interop and the SDK low-level handler hook are required for tasks. */
import {
  McpServer,
  Server,
  ProtocolError,
  ProtocolErrorCode,
  MissingRequiredClientCapabilityError,
} from "@modelcontextprotocol/server";
import type {
  Implementation,
  ServerOptions,
  ServerContext,
  JSONRPCRequest,
  Result,
  CallToolResult,
  Task,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { callHandle } from "../../shared/handle";
import type { Actor } from "../agents/access";
import { requestingClientCapabilities } from "../mcp-capabilities";
import { mediaContent } from "../media";
import { cancelJob, inspectJob, inspectJobStatus, listJobs } from "./queue";
import type { PublicJob } from "./queue";
import {
  maxQueueWaitMs,
  resultRetentionMs,
  taskPollIntervalMs,
} from "./timings";
import { waitForJob } from "./wait";

function jobTask(job: PublicJob): Task {
  const status: Task["status"] =
    job.status === "queued" ||
    job.status === "running" ||
    job.status === "waiting_on_person"
      ? "working"
      : job.status === "completed" || job.status === "cancelled"
        ? job.status
        : "failed";
  return {
    taskId: job.jobId,
    status,
    statusMessage: job.error ?? job.status,
    createdAt: new Date(job.submittedAt).toISOString(),
    lastUpdatedAt: new Date(job.updatedAt).toISOString(),
    ttl: job.expiresAt + resultRetentionMs - job.submittedAt,
    pollInterval: taskPollIntervalMs,
  };
}

export function jobTaskResult(job: PublicJob): CallToolResult {
  if (jobTask(job).status === "working") {
    throw new ApiError("job_pending", 409);
  }
  return {
    content: mediaContent(job.reply) ?? [
      { type: "text", text: JSON.stringify(job) },
    ],
    isError: job.status !== "completed",
  };
}

const taskIdInput = z.object({ taskId: callHandle });
const jobIdInput = z.object({ jobId: callHandle });
const taskExtension = "io.modelcontextprotocol/tasks";

function supportsTasks(ctx: ServerContext): boolean {
  const extensions = z
    .record(z.string(), z.unknown())
    .safeParse(requestingClientCapabilities(ctx)?.extensions);
  return extensions.success && Object.hasOwn(extensions.data, taskExtension);
}

async function modernTask(env: Env, actor: Actor, taskId: string) {
  const job = await inspectJob(env, actor, { jobId: taskId });
  const { ttl, pollInterval, ...task } = jobTask(job);
  const details = { ...task, ttlMs: ttl, pollIntervalMs: pollInterval };
  if (task.status === "completed") {
    return { ...details, result: jobTaskResult(job) };
  }
  if (task.status === "failed") {
    return {
      ...details,
      error: { code: -32_603, message: job.error ?? "job_failed" },
    };
  }
  return details;
}

class JobTaskServer extends Server {
  private readonly env: Env;
  private readonly actor: Actor;
  constructor(
    info: Implementation,
    options: ServerOptions,
    env: Env,
    actor: Actor
  ) {
    super(info, options);
    this.env = env;
    this.actor = actor;
  }

  protected override _wrapHandler(
    method: string,
    handler: (request: JSONRPCRequest, ctx: ServerContext) => Promise<Result>
  ) {
    const ordinary = super._wrapHandler(method, handler);
    if (method !== "tools/call") {
      return ordinary;
    }
    return async (
      request: JSONRPCRequest,
      ctx: ServerContext
    ): Promise<Result> => {
      if (
        request.params?.name !== "jobs" ||
        (request.params.arguments as { action?: unknown } | undefined)
          ?.action !== "wait"
      ) {
        return await ordinary(request, ctx);
      }
      const input = jobIdInput.parse(request.params.arguments);
      if (ctx.mcpReq.envelope && supportsTasks(ctx)) {
        return {
          resultType: "task",
          ...(await modernTask(this.env, this.actor, input.jobId)),
        };
      }
      if (!ctx.mcpReq.envelope && request.params.task) {
        return {
          task: jobTask(await inspectJobStatus(this.env, this.actor, input)),
        };
      }
      return await ordinary(request, ctx);
    };
  }
}

/** The SDK's handler hook keeps task dispatch outside ordinary tool-result validation. */
export class JobMcpServer extends McpServer {
  override readonly server: JobTaskServer;
  constructor(
    info: Implementation,
    options: ServerOptions,
    env: Env,
    actor: Actor
  ) {
    super(info, options);
    this.server = new JobTaskServer(info, options, env, actor);
  }
}

export function registerJobTasks(
  server: McpServer,
  env: Env,
  actor: Actor
): void {
  server.server.setRequestHandler(
    "tasks/get",
    { params: taskIdInput },
    async (input, ctx) => {
      if (ctx.mcpReq.envelope) {
        requireTaskExtension(ctx);
        return await modernTask(env, actor, input.taskId);
      }
      return jobTask(
        await inspectJobStatus(env, actor, { jobId: input.taskId })
      );
    }
  );
  server.server.setRequestHandler(
    "tasks/cancel",
    { params: taskIdInput },
    async (input, ctx) => {
      if (ctx.mcpReq.envelope) {
        requireTaskExtension(ctx);
      }
      const job = await cancelJob(env, actor, { jobId: input.taskId });
      if (!job.cancelled) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "job_already_running"
        );
      }
      return ctx.mcpReq.envelope ? {} : jobTask(job);
    }
  );
  server.server.setRequestHandler(
    "tasks/result",
    { params: taskIdInput },
    async (input, ctx) => {
      const job = await waitForJob(
        env,
        actor,
        { jobId: input.taskId },
        ctx.mcpReq.signal,
        maxQueueWaitMs
      );
      return jobTaskResult(job);
    }
  );
  server.server.setRequestHandler(
    "tasks/list",
    { params: z.object({ cursor: z.string().optional() }) },
    async () => ({ tasks: (await listJobs(env, actor)).map(jobTask) })
  );
  server.server.setRequestHandler(
    "tasks/update",
    {
      params: taskIdInput.extend({
        inputResponses: z.record(z.string(), z.unknown()),
      }),
    },
    async (input, ctx) => {
      requireTaskExtension(ctx);
      await inspectJob(env, actor, { jobId: input.taskId });
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "job_has_no_pending_input"
      );
    }
  );
}

function requireTaskExtension(ctx: ServerContext): void {
  if (!supportsTasks(ctx)) {
    throw new MissingRequiredClientCapabilityError(
      { requiredCapabilities: { extensions: { [taskExtension]: {} } } },
      "tasks_extension_required"
    );
  }
}
