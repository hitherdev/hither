import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

import { ApiError } from "../shared/api-error";
import { defined } from "../shared/backend-shortcut";
import type { BackendShortcut } from "../shared/backend-shortcut";
import { browserShortcuts } from "../shared/browser-backend";
import { desktopShortcuts } from "../shared/desktop-backend";
import { operations } from "../shared/operations";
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
/** MCP-only actions that stand for one `call` on the bundled backend. REST keeps `browser.call` and `desktop.call`. */
const shortcutActions: Record<string, Record<string, BackendShortcut>> = {
  browser: browserShortcuts,
  desktop: desktopShortcuts,
};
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
    "Run commands on the computer. `exec` runs `command` and waits up to `yieldMs` (default 5 s, max 20 s) for `status: completed`, `exitCode` and output, or returns a `sessionId`, which names its computer, so omit `deviceId`. `write` sends it `input`, or empty `input` to read new output, waiting up to `yieldMs` (default 1 s, max 20 s). `waitingForInput: true` means the output ends in a prompt. Sessions are pipes, not a terminal; start REPLs in interactive mode (`node -i`, `python3 -i`). `kill` stops it. `list` shows sessions. Commands are sandboxed unless the person approved full access; a refusal says what was blocked and is final.",
  transfer:
    "Move files too big for files_read/files_write. `download` returns a short-lived `downloadUrl` for the person or your download tool. `upload` takes the file's `size` and destination `path` and returns part upload links; once complete it is written to `path`. Both queue while the computer is offline or busy, so don't use jobs. `status` and `cancel` take its transferId, which names its computer, so omit `deviceId`.",
  local_mcp:
    "Use MCP servers already configured on the computer (Claude, Codex, Cursor, Windsurf). `servers` lists them, `tools` lists one server's tools, `call` runs one. Request `mcp` in devices `connect`; the person approves it on the computer, for lasting connections only.",
  jobs: "Work that waits for later. `queue` runs a tool action when the computer is next online (`waitUntil` deadline: default 30 minutes, max 12 hours). `wait` blocks once for a result; don't poll `status`. `list` shows recent jobs. `resolve` settles an `outcome_unknown` requestId without re-running it. `history` lists recent operations. Never retry outcome_unknown.",
  browser:
    "`navigate` takes a `url` or `direction`. `snapshot` lists refs for `click`, `fill` and `screenshot`; refs expire on navigation. `profiles` lists copied sign-ins; pass `profile` or omit it for the person's choice. One agent at a time; `release` when done. `call` runs any browser tool by `name` and `arguments`; tools/list and tools/describe {name} discover them.",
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
interface Action {
  schema: z.ZodObject;
  run: (input: Record<string, unknown>, ctx: ServerContext) => Promise<unknown>;
}
type Actions = Record<string, Action>;
function action<S extends z.ZodObject>(
  schema: S,
  run: (input: z.output<S>, ctx: ServerContext) => Promise<unknown>
): Action {
  return {
    schema,
    run: async (input, ctx) => await run(schema.parse(input), ctx),
  };
}
function issueFields(issue: z.core.$ZodIssue): string[] {
  if (issue.path.length) {
    return [issue.path.join(".")];
  }
  return "keys" in issue ? issue.keys : ["arguments"];
}
function parseAction(
  name: string,
  definition: Action,
  input: Record<string, unknown>
) {
  const parsed = definition.schema.safeParse(input);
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
function registerGroup(
  server: McpServer,
  name: string,
  actions: Actions,
  defaultAction?: string,
  env?: Env
) {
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
  const tool = server.registerTool(
    name,
    {
      title: name === "desktop" ? "Control desktop apps" : name,
      ...(toolMeta(name) ? { _meta: toolMeta(name) } : {}),
      description: descriptions[name],
      inputSchema: z.object(fields).strict(),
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
        return await definition.run(
          parseAction(`${name} ${selected}`, definition, args),
          ctx
        );
      }, env)
  );
  if (name === "jobs") {
    tool.execution = { taskSupport: "optional" };
  }
}
function operationSchema(
  operation: Operation
): z.ZodObject<Record<string, z.ZodType>> {
  return z
    .object({ ...operations[operation].schema.shape, ...shared })
    .strict();
}
function shortcutFor(
  tool: string,
  actionName: string
): BackendShortcut | undefined {
  const mapping = Object.hasOwn(shortcutActions, tool)
    ? shortcutActions[tool]
    : undefined;
  return mapping && Object.hasOwn(mapping, actionName)
    ? mapping[actionName]
    : undefined;
}
function shortcutSchema(shortcut: BackendShortcut) {
  return z.object({ ...shortcut.schema.shape, ...shared }).strict();
}
/** Turns a browser or desktop shortcut into the `call` action it stands for. */
function translateShortcut(
  tool: string,
  actionName: string,
  args: Record<string, unknown>
) {
  const shortcut = shortcutFor(tool, actionName);
  if (!shortcut) {
    return { actionName, args };
  }
  const { deviceId, requestId, profile, ...input } = parseAction(
    `${tool} ${actionName}`,
    { schema: shortcutSchema(shortcut), run: async () => {} },
    args
  );
  return {
    actionName: "call",
    args: defined({
      ...shortcut.translate(input),
      profile,
      deviceId,
      requestId,
    }),
  };
}
function operationFor(
  tool: string,
  shortcutName: string,
  shortcutArgs: Record<string, unknown>
) {
  const { actionName, args } = translateShortcut(
    tool,
    shortcutName,
    shortcutArgs
  );
  const mapping = Object.hasOwn(operationActions, tool)
    ? operationActions[tool]
    : undefined;
  const operation =
    mapping && Object.hasOwn(mapping, actionName)
      ? mapping[actionName]
      : undefined;
  if (!operation) {
    throw new ApiError(`${tool}: action: invalid action`, 400, {
      next: `Fix the arguments: ${tool} needs action.`,
    });
  }
  const input = parseAction(
    `${tool} ${actionName}`,
    { schema: operationSchema(operation), run: async () => {} },
    args
  );
  const { deviceId, requestId, ...payload } = input;
  return { operation, args: payload, deviceId, requestId };
}
function computerCallError(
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
          next: `Call jobs with ${JSON.stringify({ action: "resolve", requestId, deviceId })}.`,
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
  name: string,
  verb: string,
  input: Record<string, unknown>
) {
  const call = operationFor(name, verb, input);
  let reply = await callComputer(env, actor, call, origin);
  if (
    call.operation === "files.read" &&
    reply.error === "regular_file_required"
  ) {
    reply = await callComputer(
      env,
      actor,
      {
        deviceId: call.deviceId,
        requestId: crypto.randomUUID(),
        operation: "files.list",
        args: { path: call.args.path },
      },
      origin
    );
  }
  if (reply.error === "device_offline") {
    return {
      ...reply,
      next: "Call jobs with action queue, then jobs with action wait.",
      queue: {
        deviceId: reply.deviceId,
        operation: call.operation,
        args: call.args,
      },
    };
  }
  if (!reply.ok) {
    throw computerCallError(
      reply.error ?? "operation_failed",
      409,
      reply.requestId,
      reply.deviceId
    );
  }
  return reply;
}
export function registerToolGroups(
  server: McpServer,
  env: Env,
  actor: Actor,
  origin: string
) {
  registerGroup(server, "help", {
    guide: action(guideInput, async ({ topic }) => ({
      content: [
        { type: "text", text: await guideText(env.ASSETS, origin, topic) },
      ],
    })),
    report: action(
      reportInput,
      async (input) => await reportFeedback(env, actor, input)
    ),
  });
  const onComputer = (name: string, verb: string, schema: z.ZodObject) =>
    action(
      schema,
      async (input) =>
        await runOnComputer(env, actor, origin, name, verb, input)
    );
  for (const [name, mapping] of Object.entries(operationActions)) {
    const actions: Actions = {};
    for (const [verb, operation] of Object.entries(mapping)) {
      actions[verb] = onComputer(name, verb, operationSchema(operation));
    }
    for (const [verb, shortcut] of Object.entries(
      shortcutActions[name] ?? {}
    )) {
      actions[verb] = onComputer(name, verb, shortcutSchema(shortcut));
    }
    registerGroup(server, name, actions, defaultActions[name], env);
  }
  registerGroup(
    server,
    "devices",
    {
      list: action(
        z.object({}).strict(),
        async () => await listDevices(env, actor)
      ),
      connect: action(
        connectInput,
        async (input) => await requestComputer(env, actor, origin, input)
      ),
      status: action(
        z.object({ connectionId: z.uuid() }).strict(),
        async (input) => await statusForAgent(env, actor, input.connectionId)
      ),
      email: action(
        setupEmailInput,
        async (input) => await sendSetupEmail(env, actor, origin, input)
      ),
      extend: action(
        extensionInput,
        async (input) => await requestExtension(env, actor, input)
      ),
      save_to_account: action(
        z.object({}).strict(),
        async () => await claimAgent(env, actor, origin)
      ),
    },
    "list",
    env
  );
  registerGroup(server, "jobs", {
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
      async (input) => {
        const call = operationFor(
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
    wait: action(jobId, async (input, ctx) => {
      const job = await waitForJob(
        env,
        actor,
        input,
        ctx.mcpReq.signal,
        maxQueueWaitMs
      );
      return jobTaskResult(job);
    }),
    status: action(jobId, async (input) => {
      const job = await inspectJob(env, actor, input);
      if (job.status === "completed") {
        return jobTaskResult(job);
      }
      return job;
    }),
    cancel: action(jobId, async (input) => await cancelJob(env, actor, input)),
    list: action(z.object({}).strict(), async () => ({
      jobs: await listJobs(env, actor),
    })),
    resolve: action(
      resolveInput,
      async (input) => await resolveOperation(env, actor, input)
    ),
    history: action(
      z.object({}).strict(),
      async () => await listOperations(env, actor)
    ),
  });
  registerJobTasks(server, env, actor);
}
