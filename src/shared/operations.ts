/* oxlint-disable unicorn/text-encoding-identifier-case -- The public encoding identifier is utf8. */
import { z } from "zod";

import { ApiError } from "./api-error";
import { callHandle, transferHandle } from "./handle";
import type {
  Operation,
  OperationArgs,
  OperationCall,
} from "./operation-types";

export type { Operation } from "./operation-types";

const path = z.string().min(1).max(4096);
const content = z
  .string()
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= 1_000_000,
    "Content exceeds 1 MB; use transfer chunks."
  );
const transferId = transferHandle;

function isRelativeGlob(pattern: string): boolean {
  if (
    pattern.startsWith("/") ||
    pattern.startsWith("\\") ||
    pattern === "~" ||
    pattern.startsWith("~/") ||
    pattern.startsWith("~\\") ||
    /^[a-zA-Z]:/.test(pattern)
  ) {
    return false;
  }
  return !pattern.split(/[/\\]/).includes("..");
}

const relativeGlob = z
  .string()
  .min(1)
  .max(4096)
  .refine(isRelativeGlob, "glob is relative to path");

const page = {
  cursor: z.string().max(32_000).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
};
const scope = {
  path,
  ...page,
  depth: z.number().int().min(1).max(20).optional(),
};
// Search owns its time budget; only listing lets the agent shorten it.
const traversal = {
  ...scope,
  timeoutMs: z.number().int().min(100).max(3000).optional(),
};
// A session is named by the exec or start call that began it.
const sessionId = callHandle;
export const operations = {
  "shell.start": {
    schema: z
      .object({
        command: z.string().min(1).max(100_000),
        cwd: path.optional(),
      })
      .strict(),
    readOnly: false,
  },
  "shell.read": {
    schema: z
      .object({
        sessionId,
        cursor: z.number().int().nonnegative().optional(),
        maxBytes: z.number().int().min(4).max(524_288).optional(),
        waitMs: z.number().int().min(0).max(20_000).optional(),
      })
      .strict(),
    readOnly: true,
  },
  "shell.write": {
    schema: z
      .object({
        sessionId,
        // Sent as is, spaces and newlines included; `shell.read` waits for output.
        input: content.refine((value) => value.length > 0, "input is empty"),
        cursor: z.number().int().nonnegative().optional(),
        yieldMs: z.number().int().min(0).max(20_000).optional(),
      })
      .strict(),
    readOnly: false,
  },
  "shell.status": {
    schema: z.object({ sessionId }).strict(),
    readOnly: true,
  },
  "shell.kill": {
    schema: z.object({ sessionId }).strict(),
    readOnly: false,
  },
  "shell.list": {
    schema: z.object({}).strict(),
    readOnly: true,
  },

  "files.read": {
    schema: z
      .object({
        path,
        ...page,
        offset: z.number().int().nonnegative().optional(),
        tail: z.boolean().optional(),
        encoding: z.literal("base64").optional(),
        sheet: z.string().optional(),
      })
      .strict(),
    readOnly: true,
  },
  "files.list": {
    schema: z
      .object({
        ...traversal,
        // Matched against each entry's path relative to `path`.
        glob: relativeGlob.optional(),
      })
      .strict(),
    readOnly: true,
  },
  "files.stat": {
    schema: z.object({ path }).strict(),
    readOnly: true,
  },
  "files.search": {
    schema: z
      .object({
        ...scope,
        query: z
          .string()
          .min(1)
          .max(1000)
          .refine((s) => !s.includes("\n")),
        mode: z.enum(["names", "content"]).optional(),
        maxBytes: z.number().int().min(1).max(16_000_000).optional(),
      })
      .strict(),
    readOnly: true,
  },
  "files.write": {
    schema: z
      .object({
        path,
        content: z.string().max(1_333_336),
        encoding: z.enum(["utf8", "base64"]).optional(),
      })
      .strict()
      .superRefine((value, ctx) => {
        const bytes =
          value.encoding === "base64"
            ? (value.content.length * 3) / 4 -
              (/[=]+$/.exec(value.content)?.[0].length ?? 0)
            : new TextEncoder().encode(value.content).length;
        if (bytes > 1_000_000) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message: "Content exceeds 1 MB.",
          });
        }
        if (
          value.encoding === "base64" &&
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            value.content
          )
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message: "Invalid base64.",
          });
        }
      }),
    readOnly: false,
  },
  "files.edit": {
    schema: z
      .object({
        path,
        edits: z
          .array(
            z
              .object({
                oldText: content.refine((value) => value.length > 0),
                newText: content,
                replaceAll: z.boolean().optional(),
              })
              .strict()
          )
          .min(1),
        expectedMtime: z.number().optional(),
      })
      .strict(),
    readOnly: false,
  },
  "shell.exec": {
    schema: z
      .object({
        command: z.string().min(1).max(100_000),
        cwd: path.optional(),
        yieldMs: z.number().int().min(0).max(20_000).optional(),
        timeoutMs: z.number().int().min(1000).max(55_000).optional(),
      })
      .strict(),
    readOnly: false,
  },
  "bulk.export": {
    schema: z.object({ path, destination: path.optional() }).strict(),
    readOnly: false,
  },
  "bulk.upload": {
    schema: z
      .object({
        size: z.number().int().min(0),
        path,
      })
      .strict(),
    readOnly: false,
  },
  "bulk.status": {
    schema: z.object({ transferId }).strict(),
    readOnly: true,
  },
  "bulk.cancel": {
    schema: z.object({ transferId }).strict(),
    readOnly: false,
  },
  "mcp.servers": {
    schema: z.object({}).strict(),
    readOnly: true,
  },
  "mcp.tools": {
    schema: z.object({ server: z.string().min(1).max(200) }).strict(),
    readOnly: true,
  },
  "mcp.call": {
    schema: z
      .object({
        server: z.string().min(1).max(200),
        tool: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    readOnly: false,
  },
  "desktop.call": {
    schema: z
      .object({
        name: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    readOnly: false,
  },
  "browser.call": {
    schema: z
      .object({
        profile: z.uuid().optional(),
        name: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    readOnly: false,
  },
} satisfies {
  [O in Operation]: {
    schema: z.ZodType<OperationArgs<O>>;
    readOnly: boolean;
  };
};

/**
 * Browser and desktop tools that only look. Unknown names keep a receipt, as
 * does any call carrying a field that could name a file to write.
 */
const readOnlyBackendTools: Record<string, Set<string>> = {
  "browser.call": new Set([
    "tools/list",
    "tools/describe",
    "profiles/list",
    "take_snapshot",
    "take_screenshot",
    "list_pages",
    "list_console_messages",
    "list_network_requests",
  ]),
  "desktop.call": new Set([
    "tools/list",
    "tools/describe",
    "desktop_snapshot",
    "desktop_screenshot",
  ]),
};

function writesNoFile(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => !/path|file|output|dir/i.test(key)))
  );
}

/** Keep a receipt for unknown tools and for screenshots saved to disk. */
export function isReadOnlyCall(operation: string, args: unknown): boolean {
  if (!Object.hasOwn(operations, operation)) {
    return false;
  }
  if (operations[operation as Operation].readOnly) {
    return true;
  }
  return (
    Object.hasOwn(readOnlyBackendTools, operation) &&
    typeof args === "object" &&
    args !== null &&
    "name" in args &&
    typeof args.name === "string" &&
    readOnlyBackendTools[operation]!.has(args.name) &&
    (!("arguments" in args) || writesNoFile(args.arguments))
  );
}

/** An upload's destination check, sent before the transfer has an ID or bytes. */
function isUploadCheck(operation: string, args: unknown): boolean {
  return (
    operation === "bulk.upload" &&
    (typeof args !== "object" ||
      args === null ||
      !("transferId" in args) ||
      args.transferId === undefined)
  );
}

/**
 * Whether a call sent to the helper keeps a receipt there, so resolve can
 * report its outcome. Only those replies need a delivery acknowledgement.
 */
export function isJournaledCall(operation: string, args: unknown): boolean {
  return (
    Object.hasOwn(operations, operation) &&
    !isReadOnlyCall(operation, args) &&
    !isUploadCheck(operation, args)
  );
}

export const operationNames = Object.keys(operations) as Operation[];
export const operationName = z.enum(operationNames);
export function validateOperation(name: string, args: unknown): OperationCall {
  const parsedName = operationName.safeParse(name);
  if (!parsedName.success) {
    throw new ApiError("unknown_operation", 400);
  }
  const parsedArgs = operations[parsedName.data].schema.safeParse(args);
  if (!parsedArgs.success) {
    throw new ApiError("invalid_operation_arguments", 400);
  }
  // The selected schema validates the arguments for this operation name.
  return { operation: parsedName.data, args: parsedArgs.data } as OperationCall;
}
