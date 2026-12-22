import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

import { ApiError } from "../shared/api-error";
import { defined } from "../shared/backend-shortcut";
import type { BackendShortcut } from "../shared/backend-shortcut";
import { browserShortcuts } from "../shared/browser-backend";
import { desktopShortcuts } from "../shared/desktop-backend";
import { parseCallId } from "../shared/handle";
import { operations, isReadOnlyCall } from "../shared/operations";
import type { Operation } from "../shared/operations";
import {
  invoke,
  listDevices,
  listOperations,
  resolveCallDevice,
} from "./agents/access";
import type { Actor } from "./agents/access";
import { claimAgent } from "./agents/claim";
import { recordRefusal } from "./analytics/operations";
import {
  connectInput,
  requestComputer,
  statusForAgent,
} from "./connections/connect";
import { extensionInput, requestExtension } from "./connections/extensions";
import { setupEmailInput, sendSetupEmail } from "./connections/setup-email";
import { reportFeedback, reportInput } from "./feedback";
import { waitFields } from "./jobs/deadline";
import { registerJobTasks, jobTaskResult } from "./jobs/mcp-tasks";
import {
  cancelJob,
  inspectJob,
  jobInput,
  listJobs,
  queueJob,
} from "./jobs/queue";
import { resolveOperation } from "./jobs/resolution";
import { maxQueueWaitMs } from "./jobs/timings";
import { waitForJob } from "./jobs/wait";
import { cardMeta } from "./mcp-cards";
import { guideInput, guideText } from "./mcp-guides";
import { toolResult } from "./mcp-result";

const operationActions: Record<string, Record<string, Operation>> = {
  files_read: {
    read: "files.read",
    list: "files.list",
    stat: "files.stat",
    search: "files.search",
  },
  files_write: { write: "files.write", edit: "files.edit" },
  terminal: {
    exec: "shell.exec",
    read: "shell.read",
    write: "shell.write",
    kill: "shell.kill",
    list: "shell.list",
  },
  transfer: {
    download: "bulk.export",
    upload: "bulk.upload",
    status: "bulk.status",
    cancel: "bulk.cancel",
  },
  browser: { call: "browser.call" },
  desktop: { call: "desktop.call" },
  local_mcp: { servers: "mcp.servers", tools: "mcp.tools", call: "mcp.call" },
};
// A hint for the token query only. The SDK validates the action and
// resolveCallDevice independently checks its actual machine before use.
const machineRequest = z.object({
  method: z.literal("tools/call"),
  params: z.object({
    name: z.string(),
    arguments: z
      .object({
        action: z.string().optional(),
        deviceId: z.uuid().optional(),
        sessionId: z.string().optional(),
        transferId: z.string().optional(),
        args: z.object({ sessionId: z.string().optional() }).optional(),
      })
      .optional(),
  }),
});

export function machineTarget(body: unknown) {
  const request = machineRequest.safeParse(body);
  if (!request.success) {
    return;
  }
  const { name, arguments: args = {} } = request.data.params;
  if (name === "jobs") {
    if (args.action === "queue" || args.action === "resolve") {
      return targetFrom(args.deviceId, args.args?.sessionId);
    }
  } else if (Object.hasOwn(operationActions, name)) {
    return targetFrom(args.deviceId, args.sessionId ?? args.transferId);
  }
}

function targetFrom(deviceId?: string, handle?: string) {
  return {
    deviceId: deviceId ?? (handle ? parseCallId(handle)?.deviceId : undefined),
  };
}

/** MCP-only actions that stand for one `call` on the bundled backend. REST keeps `browser.call` and `desktop.call`. */
const shortcutActions: Record<string, Record<string, BackendShortcut>> = {
  browser: browserShortcuts,
  desktop: desktopShortcuts,
};
const readWaitMs = 15_000;
const defaultActions: Record<string, string> = {
  files_read: "read",
  terminal: "exec",
  browser: "call",
  desktop: "call",
};
const descriptions: Record<string, string> = {
  help: "`guide` explains Hither usage and troubleshooting. `report` files a private issue about a Hither failure or feedback; tell the person its reference.",
  desktop:
    "Control desktop apps after separate local approval. `snapshot` lists elements with refs for `click` and `type`. `press` sends a key `combo`; `launch` opens an `app`. `call` runs any desktop tool by `name` and `arguments`; tools/list and tools/describe {name} discover them. Input goes in the background. The person sees your agent cursor; desktop_cursor_overlay_enable styles it, desktop_cursor_overlay_disable hides it.",
  devices:
    "Your computers and how to add one. `list` shows each computer's id, name, online state, whether its helper needs an update, and access expiry; other tools pick your only computer automatically. `connect` returns a setup link for the person; ask before `email` sends it to them. `status` follows a connectionId. `extend` asks the owner to keep a temporary connection. `save_to_account` returns a link to move you into the person's account.",
  files_read:
    "Read the computer's files. `read` returns text (whole file up to 1 MB, or `offset`/`limit` lines, or `tail`), images and PDFs as native content, Excel, Word and PowerPoint files as text (`sheet` picks a sheet), other binary files as `binary: true`, or a folder's entries. `encoding` `base64` returns any file's exact bytes up to 1 MB. `list` walks folders; `glob` (`**/*.py`) matches paths relative to `path`. `stat` gives size, type and mtime. `search` finds text in files or names. Paths may start with `~`. If `status` isn't `complete`, pass `cursor` to continue; an empty incomplete result doesn't prove absence.",
  files_write:
    "Change files on the computer. `write` replaces a file (UTF-8, or base64 for binary, up to 1 MB). `edit` applies `edits` (`oldText` → `newText`, in order); each must match once unless `replaceAll`, and nothing is written if one fails. `expectedMtime` refuses if the file changed. Both return the change, so don't re-read to check.",
  terminal:
    "`exec` runs `command` on the computer, waiting up to `yieldMs` (default 5 s), or returns a `sessionId` naming its computer (omit `deviceId`). `read` returns output after `cursor`, waiting up to `waitMs` (default 15 s); `more: true`: read again. `write` sends `input`; a newline submits it. `waitingForInput: true`: a prompt is showing. No TTY: start REPLs interactively (`node -i`, `python3 -i`). `kill` stops one; `list` shows them. Commands are sandboxed unless the person approved full access; refusals are final.",
  transfer:
    "Move files too big for files_read/files_write. `download` returns a short-lived `downloadUrl` for the person or your download tool. `upload` takes the file's `size` and destination `path` and returns part upload links; once complete it is written to `path`. Both queue while the computer is offline or busy, so don't use jobs. `status` and `cancel` take its transferId, which names its computer, so omit `deviceId`.",
  local_mcp:
    "Use MCP servers already configured on the computer (Claude, Codex, Cursor, Windsurf). `servers` lists them, `tools` lists one server's tools, `call` runs one. Request `mcp` in devices `connect`; the person approves it on the computer, for lasting connections only.",
  jobs: "Work that waits for later. `queue` runs a tool action when the computer is next online (`waitUntil` deadline: default 30 minutes, max 12 hours). `wait` blocks once for a result; don't poll `status`. `list` shows recent jobs, `history` recent operations. `resolve` settles an `outcome_unknown` requestId without re-running it. Never retry outcome_unknown.",
  browser:
    "`navigate` takes a `url` or `direction`. `snapshot` lists refs for `click`, `fill` and `screenshot`. `profiles` lists sign-ins; pass `profile` or omit it for the default. `release` frees it. `call` runs any browser tool by `name` and `arguments`; tools/list and tools/describe {name} discover them.",
};
const shared = {
  // The devices description says one computer is picked automatically.
  deviceId: z.uuid().optional(),
  requestId: z.uuid().optional(),
};
const jobId = jobInput;
const resolveInput = z
  .object({
    deviceId: z.uuid().optional(),
    requestId: z.string().min(1).max(100),
  })
  .strict();
interface ToolRequest {
  env: Env;
  actor: Actor;
  origin: string;
}
interface Action {
  schema: z.ZodObject;
  run: (
    name: string,
    input: Record<string, unknown>,
    request: ToolRequest,
    ctx: ServerContext
  ) => Promise<unknown>;
}
type Actions = Record<string, Action>;
function action<S extends z.ZodObject>(
  schema: S,
  run: (
    input: z.output<S>,
    request: ToolRequest,
    ctx: ServerContext
  ) => Promise<unknown>
): Action {
  return {
    schema,
    run: async (name, input, request, ctx) =>
      await run(parseAction(name, schema, input), request, ctx),
  };
}
function issueFields(issue: z.core.$ZodIssue): string[] {
  if (issue.path.length) {
    return [issue.path.join(".")];
  }
  return "keys" in issue ? issue.keys : ["arguments"];
}
function parseAction<S extends z.ZodObject>(
  name: string,
  schema: S,
  input: Record<string, unknown>
) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const field =
      issue && issue.path.length > 0
        ? issue.path.join(".")
        : issue && "keys" in issue
          ? issue.keys.join(", ")
          : "arguments";
    throw new ApiError(
      `${name}: ${field}: ${issue?.message ?? "invalid input"}`,
      400,
      {
        next: `Fix the arguments: ${name} needs ${[...new Set(parsed.error.issues.flatMap(issueFields))].join(", ")}.`,
      }
    );
  }
  return parsed.data;
}
/** Clients that defer tool loading keep `devices` loaded, since it is how an agent finds a computer. */
function toolMeta(name: string) {
  const card = cardMeta(name);
  return name === "devices" ? { ...card, "anthropic/alwaysLoad": true } : card;
}
function group(name: string, actions: Actions, defaultAction?: string) {
  const fields: Record<string, z.ZodType> = {};
  for (const definition of Object.values(actions)) {
    for (const [key, value] of Object.entries(definition.schema.shape)) {
      fields[key] =
        value instanceof z.ZodDefault
          ? z.optional(value.unwrap())
          : (value as z.ZodType).optional();
    }
  }
  const names = Object.keys(actions);
  fields.action = defaultAction
    ? z.enum(names).default(defaultAction)
    : z.enum(names);
  return {
    name,
    actions,
    defaultAction,
    inputSchema: z.object(fields).strict(),
    meta: toolMeta(name),
  };
}

function registerGroup(
  server: McpServer,
  request: ToolRequest,
  { name, actions, defaultAction, inputSchema, meta }: ReturnType<typeof group>
) {
  // Job cards already have their status. Fetch extra presentation data
  // only for connections and transfers.
  const cardEnv =
    name === "devices" || name === "transfer" ? request.env : undefined;
  const tool = server.registerTool(
    name,
    {
      title: name === "desktop" ? "Control desktop apps" : name,
      ...(meta ? { _meta: meta } : {}),
      description: descriptions[name],
      inputSchema,
      annotations: {
        readOnlyHint: name === "files_read",
        destructiveHint: !["devices", "files_read", "help"].includes(name),
        openWorldHint: true,
      },
    },
    async (input, ctx) =>
      await toolResult(async () => {
        const { action: chosen, ...args } = input;
        const selected =
          typeof chosen === "string" ? chosen : (defaultAction ?? "");
        const definition: Action | undefined = Object.hasOwn(actions, selected)
          ? actions[selected]
          : undefined;
        if (!definition) {
          throw new ApiError(`${name}: action: invalid action`, 400, {
            next: `Fix the arguments: ${name} needs action.`,
          });
        }
        return await definition.run(`${name} ${selected}`, args, request, ctx);
      }, cardEnv)
  );
  if (name === "jobs") {
    tool.execution = { taskSupport: "optional" };
  }
}
interface MachineAction {
  operation: Operation;
  schema: z.ZodObject;
  shortcut?: BackendShortcut;
}

function machineActions(name: string, mapping: Record<string, Operation>) {
  const actions = new Map<string, MachineAction>();
  for (const [verb, operation] of Object.entries(mapping)) {
    actions.set(verb, {
      operation,
      schema: z
        .object({ ...operations[operation].schema.shape, ...shared })
        .strict(),
    });
  }
  for (const [verb, shortcut] of Object.entries(shortcutActions[name] ?? {})) {
    actions.set(verb, {
      operation: mapping.call!,
      shortcut,
      schema: z.object({ ...shortcut.schema.shape, ...shared }).strict(),
    });
  }
  return actions;
}

const machineTools = new Map(
  Object.entries(operationActions).map(([name, mapping]) => [
    name,
    machineActions(name, mapping),
  ])
);

function queuedOperation(
  tool: string,
  verb: string,
  input: Record<string, unknown>
) {
  const definition = machineTools.get(tool)?.get(verb);
  if (!definition) {
    throw new ApiError(`${tool}: action: invalid action`, 400, {
      next: `Fix the arguments: ${tool} needs action.`,
    });
  }
  return operationFor(
    definition,
    parseAction(`${tool} ${verb}`, definition.schema, input)
  );
}

function operationFor(
  { operation, shortcut }: MachineAction,
  input: Record<string, unknown>
) {
  const { deviceId, requestId, ...payload } = input;
  if (shortcut) {
    const { profile, ...args } = payload;
    return {
      operation,
      args: defined({ ...shortcut.translate(args), profile }),
      deviceId,
      requestId,
    };
  }
  // An agent following a session waits for its output instead of polling.
  if (operation === "shell.read" && payload.waitMs === undefined) {
    payload.waitMs = readWaitMs;
  }
  return { operation, args: payload, deviceId, requestId };
}
function computerCallError(
  call: ReturnType<typeof operationFor>,
  code: string,
  status: number,
  requestId: string,
  deviceId: string,
  details: Record<string, unknown> = {}
) {
  return new ApiError(code, status, {
    ...details,
    requestId,
    deviceId,
    ...(code === "outcome_unknown"
      ? {
          next: isReadOnlyCall(call.operation, call.args)
            ? "The helper keeps no result for this read. Do not retry automatically. Tell the person the result was lost."
            : `Call jobs with ${JSON.stringify({ action: "resolve", requestId, deviceId })}.`,
        }
      : {}),
  });
}
async function callComputer(
  env: Env,
  actor: Actor,
  call: ReturnType<typeof operationFor>,
  origin: string
) {
  let route: Awaited<ReturnType<typeof resolveCallDevice>>;
  try {
    route = await resolveCallDevice(env, actor, {
      ...call,
      deviceId: shared.deviceId.parse(call.deviceId),
    });
  } catch (error) {
    recordRefusal(
      env,
      actor,
      { operation: call.operation, mode: "direct" },
      error
    );
    throw error;
  }
  const { deviceId } = route;
  const requestId =
    shared.requestId.parse(call.requestId) ?? crypto.randomUUID();
  try {
    const reply = await invoke(
      env,
      actor,
      { ...call, deviceId, requestId },
      origin,
      route
    );
    return { ...reply, requestId, deviceId };
  } catch (error) {
    if (error instanceof ApiError) {
      throw computerCallError(
        call,
        error.message,
        error.status,
        requestId,
        deviceId,
        error.details
      );
    }
    throw error;
  }
}
async function runOnComputer(
  env: Env,
  actor: Actor,
  origin: string,
  call: ReturnType<typeof operationFor>,
  queued: { tool: string; args: Record<string, unknown> }
) {
  const reply = await callComputer(env, actor, call, origin);
  if (reply.error === "device_offline") {
    return {
      ...reply,
      next: "Call jobs with the arguments in queue, then jobs with action wait.",
      queue: { action: "queue", deviceId: reply.deviceId, ...queued },
    };
  }
  if (!reply.ok) {
    throw computerCallError(
      call,
      reply.error ?? "operation_failed",
      409,
      reply.requestId,
      reply.deviceId
    );
  }
  return call.operation.startsWith("shell.") ? withDrainHint(reply) : reply;
}
/** Output past one page stays on the computer until `read` drains it. */
function withDrainHint<R extends { result?: unknown }>(reply: R): R {
  const { result } = reply;
  if (
    !result ||
    typeof result !== "object" ||
    !("more" in result) ||
    result.more !== true ||
    !("sessionId" in result) ||
    !("cursor" in result)
  ) {
    return reply;
  }
  return {
    ...reply,
    next: `More output is buffered. Call terminal with ${JSON.stringify({ action: "read", sessionId: result.sessionId, cursor: result.cursor })}.`,
  };
}
// Schemas and definitions are fixed for the lifetime of a Worker isolate.
// Handlers receive the authenticated request separately on every call.
const helpGroup = group("help", {
  guide: action(guideInput, async ({ topic }, { env, origin }) => ({
    content: [
      { type: "text", text: await guideText(env.ASSETS, origin, topic) },
    ],
  })),
  report: action(
    reportInput,
    async (input, { env, actor }) => await reportFeedback(env, actor, input)
  ),
});
const machineGroups = Array.from(machineTools, ([name, definitions]) => {
  const actions: Actions = {};
  for (const [verb, definition] of definitions) {
    actions[verb] = action(
      definition.schema,
      async (input, { env, actor, origin }) => {
        const { deviceId: _, requestId: __, ...args } = input;
        return await runOnComputer(
          env,
          actor,
          origin,
          operationFor(definition, input),
          { tool: name, args: { action: verb, ...args } }
        );
      }
    );
  }
  return group(name, actions, defaultActions[name]);
});
const deviceGroup = group(
  "devices",
  {
    list: action(
      z.object({}).strict(),
      async (_, { env, actor }) => await listDevices(env, actor)
    ),
    connect: action(
      connectInput,
      async (input, { env, actor, origin }) =>
        await requestComputer(env, actor, origin, input)
    ),
    status: action(
      z.object({ connectionId: z.uuid() }).strict(),
      async (input, { env, actor }) =>
        await statusForAgent(env, actor, input.connectionId)
    ),
    email: action(
      setupEmailInput,
      async (input, { env, actor, origin }) =>
        await sendSetupEmail(env, actor, origin, input)
    ),
    extend: action(
      extensionInput,
      async (input, { env, actor }) => await requestExtension(env, actor, input)
    ),
    save_to_account: action(
      z.object({}).strict(),
      async (_, { env, actor, origin }) => await claimAgent(env, actor, origin)
    ),
  },
  "list"
);
const jobsGroup = group("jobs", {
  queue: action(
    z
      .object({
        ...shared,
        // Transfers queue on their own, so they aren't jobs.
        tool: z.enum(
          Object.keys(operationActions).filter((name) => name !== "transfer")
        ),
        args: z
          .record(z.string(), z.unknown())
          .describe("Action fields, including action."),
        ...waitFields,
      })
      .strict(),
    async (input, { env, actor, origin }) => {
      const call = queuedOperation(
        input.tool,
        String(input.args.action),
        Object.fromEntries(
          Object.entries({ ...input.args, deviceId: input.deviceId }).filter(
            ([key]) => key !== "action"
          )
        )
      );
      return await queueJob(
        env,
        actor,
        {
          ...call,
          expiresInSeconds: input.expiresInSeconds,
          waitUntil: input.waitUntil,
          timeZone: input.timeZone,
          operation: call.operation,
          args: call.args,
          requestId: input.requestId ?? crypto.randomUUID(),
        },
        origin
      );
    }
  ),
  wait: action(jobId, async (input, { env, actor }, ctx) => {
    const job = await waitForJob(
      env,
      actor,
      input,
      ctx.mcpReq.signal,
      maxQueueWaitMs
    );
    return jobTaskResult(job);
  }),
  status: action(jobId, async (input, { env, actor }) => {
    const job = await inspectJob(env, actor, input);
    if (job.status === "completed") {
      return jobTaskResult(job);
    }
    return job;
  }),
  cancel: action(
    jobId,
    async (input, { env, actor }) => await cancelJob(env, actor, input)
  ),
  list: action(z.object({}).strict(), async (_, { env, actor }) => ({
    jobs: await listJobs(env, actor),
  })),
  resolve: action(
    resolveInput,
    async (input, { env, actor }) => await resolveOperation(env, actor, input)
  ),
  history: action(
    z.object({}).strict(),
    async (_, { env, actor }) => await listOperations(env, actor)
  ),
});
const groups = [helpGroup, ...machineGroups, deviceGroup, jobsGroup];
export function registerToolGroups(
  server: McpServer,
  env: Env,
  actor: Actor,
  origin: string
) {
  const request = { env, actor, origin };
  for (const definition of groups) {
    registerGroup(server, request, definition);
  }
  registerJobTasks(server, env, actor);
}
