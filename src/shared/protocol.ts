import { z } from "zod";

import { permissionsSchema } from "./permissions";
import type { Permissions } from "./permissions";

export const helperProtocolVersion = 17;

export const sessionPoliciesSchema = z.object({
  policies: z.array(
    z.object({
      authority: z.string(),
      expiresAt: z.number().nullable(),
      permissions: permissionsSchema,
    })
  ),
});

/** What one connection may do on the computer; the helper enforces it. */
export interface AccessPolicy {
  permissions: Permissions;
  /** Allowed folders; they limit only a `selected` read or write scope. */
  allow: string[];
  block: string[];
  authority: string;
  expiresAt?: number | null;
  checkedAt?: number;
  temporary?: boolean;
  /** When present, the only MCP server IDs this connection may list or call. */
  mcpServers?: string[];
  /**
   * Set when the machine's trusted account granted this connection remotely:
   * the helper accepts it only within its own record of that account's
   * sharing limit at this revision.
   */
  trust?: { account: string; revision: number };
}

export interface Invocation {
  id: string;
  deadline?: number;
  /** Queued exec waits for exit and retains its final reply for reconnect. */
  queuedTerminal?: boolean;
  operation: string;
  args: unknown;
  policy?: AccessPolicy;
}
export type HelperCall = Invocation & { args: Record<string, unknown> };
/** A heartbeat the helper sends while a call runs. */
const operationProgressSchema = z
  .object({
    status: z.enum(["running", "waiting_on_person"]),
    reason: z.literal("macos_protected_path_heuristic").optional(),
    path: z.string().max(16_384).optional(),
  })
  .strict();
export type OperationProgress = z.infer<typeof operationProgressSchema>;

/** Every frame the helper sends: a call's final reply or its progress. */
export const operationReplySchema = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  progress: operationProgressSchema.optional(),
});
export type OperationReply = z.infer<typeof operationReplySchema>;

/**
 * Transfer failure codes for a network drop, a timeout or a server error
 * while the helper downloads a delivery. The helper retries these in place;
 * a delivery that still fails with one goes back to the queue.
 */
export const transientTransferFailures: ReadonlySet<string> = new Set([
  "bulk_network_error",
  "bulk_network_timeout",
  "bulk_download_failed",
  "bulk_server_error",
]);

export interface HelperUpdateRequired {
  type: "helper.update_required";
}
