import type { HelperCall, OperationReply } from "../shared/protocol";
import { callBrowser } from "./browser/browser";
import { fileOperations } from "./files/files";
import { callTool, listServers, listTools } from "./mcp";
import { callDesktop } from "./plugins/desktop";
import { checkFilePath, checkOperation } from "./policy";
import { audit, pathOf, readConfig, stringOf } from "./state";
import type { Config } from "./state";
import { sessionOperation } from "./terminal/sessions";
import {
  checkUploadDestination,
  startBulkJob,
  transferFailure,
} from "./transfers";

type Handler = (call: HelperCall, config: Config) => Promise<unknown>;

const handlers = new Map<string, Handler>([
  ...Array.from(fileOperations, ([name, handle]): [string, Handler] => [
    name,
    async (call) => await handle(call.args, call.policy),
  ]),
  ["desktop.call", async (call) => await callDesktop(call.args, call.policy)],
  ["browser.call", async (call) => await callBrowser(call.args, call.policy)],
  ["mcp.servers", async (call) => await listServers(call.policy)],
  [
    "mcp.tools",
    async (call) =>
      await listTools(stringOf(call.args.server, "server"), call.policy),
  ],
  [
    "mcp.call",
    async (call) =>
      await callTool(
        stringOf(call.args.server, "server"),
        stringOf(call.args.tool, "tool"),
        call.args.arguments as Record<string, unknown> | undefined,
        call.policy
      ),
  ],
  ["bulk.export", startTransfer],
  ["bulk.upload", upload],
]);

export async function operate(
  call: HelperCall,
  config: Config,
  exec?: Handler
): Promise<OperationReply> {
  try {
    checkOperation(call.policy, call.operation);
    const input = { ...call, args: call.args ?? {} };
    if (
      typeof input.args.path === "string" &&
      input.operation !== "shell.exec"
    ) {
      await checkPathAccess(input.policy, input.operation, input.args.path);
    }
    const handler =
      input.operation.startsWith("shell.") && input.operation !== "shell.exec"
        ? sessionOperation
        : input.operation === "shell.exec"
          ? exec
          : handlers.get(input.operation);
    if (!handler) {
      throw new Error("unknown_operation");
    }
    return { id: call.id, ok: true, result: await handler(input, config) };
  } catch (error) {
    return {
      id: call.id,
      ok: false,
      error: operationFailure(call.operation, error),
    };
  }
}

const writes = new Set(["files.write", "bulk.upload"]);
/** An edit returns a diff of what it changed, so it needs read as well. */
async function checkPathAccess(
  policy: HelperCall["policy"],
  operation: string,
  path: string
) {
  const local = pathOf(path);
  if (operation === "files.edit") {
    await checkFilePath(policy, local, "read");
  }
  const access =
    writes.has(operation) || operation === "files.edit" ? "write" : "read";
  await checkFilePath(policy, local, access);
}

/**
 * The service asks before the agent uploads, with only `path` and `size`, and
 * again to deliver, with the transfer's endpoint. Both check the destination.
 */
async function upload(call: HelperCall, config: Config): Promise<unknown> {
  const path = pathOf(call.args.path);
  const { size } = call.args;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    throw new Error("invalid_transfer_size");
  }
  if (call.args.transferId === undefined) {
    await checkUploadDestination(path, size);
    return { writable: true };
  }
  return await startTransfer(call, config);
}

async function startTransfer(
  call: HelperCall,
  config: Config
): Promise<unknown> {
  const job = {
    transferId: stringOf(call.args.transferId, "transfer_id"),
    path: pathOf(call.args.path),
    endpoint: stringOf(call.args.endpoint, "endpoint"),
    size: typeof call.args.size === "number" ? call.args.size : undefined,
  };
  return await startBulkJob(
    call.operation === "bulk.export" ? "export" : "upload",
    job,
    config.url,
    {
      check: async () => {
        const current = await readConfig();
        if (current.token !== config.token) {
          throw new Error("device_revoked");
        }
        await checkFilePath(
          call.policy,
          job.path,
          call.operation === "bulk.export" ? "read" : "write"
        );
      },
      finished: async (ok, error) =>
        await audit(
          { ...call, id: job.transferId },
          { id: job.transferId, ok, error }
        ),
    }
  );
}

function operationFailure(operation: string, error: unknown): string {
  if (operation.startsWith("bulk.")) {
    return transferFailure(error);
  }
  return error instanceof Error ? error.message : "operation_failed";
}
