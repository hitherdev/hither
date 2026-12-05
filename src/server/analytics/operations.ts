import { waitUntil } from "cloudflare:workers";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { operationName } from "../../shared/operations";
import { operationCapability } from "../../shared/permissions";
import { agentKindLabel } from "../../shared/product-events";
import type {
  AgentKind,
  Client,
  ExecutionMode,
} from "../../shared/product-events";
import type { Actor } from "../agents/policy";
import { knownOperationError } from "../operation-errors";
import { pseudonym } from "./analytics";

/** What the Worker tells the broker about a call's agent, for labels and milestones. */
export interface CallTelemetry {
  grantId: string;
  approvedAt: number | null;
  client: Client;
  agentKind: AgentKind;
}

type RecordType =
  | "direct_call"
  | "job_terminal"
  | "call_refused"
  | "transfer_terminal";
type Outcome =
  | "completed"
  | "failed"
  | "outcome_unknown"
  | "cancelled"
  | "expired";

export interface OperationRecord {
  agentId: string;
  recordType: RecordType;
  operation: string;
  outcome: Outcome;
  /** A status or error code; anything that isn't a short slug becomes `other`. */
  error?: string | null;
  client: Client | null;
  agentKind: AgentKind | null;
  executionMode: ExecutionMode;
  durationMs: number;
}
type Defer = (promise: Promise<unknown>) => void;

function errorCode(outcome: Outcome, error: string | null | undefined) {
  if (outcome === "completed" || !error) {
    return "";
  }
  return knownOperationError(error) ? error : "other";
}

/** A direct call's stored status, as an outcome. */
export function callOutcome(status: string): Outcome {
  if (status === "completed" || status === "outcome_unknown") {
    return status;
  }
  return "failed";
}

/**
 * Writes one Analytics Engine row. Column positions are a stable contract:
 * add new fields at the end.
 */
export function recordOperation(
  env: Env,
  record: OperationRecord,
  defer: Defer = waitUntil
): void {
  // Local and test Workers run without the binding.
  const dataset = env.ANALYTICS as AnalyticsEngineDataset | undefined;
  if (!dataset || skipped(record)) {
    return;
  }
  const operation = operationName.safeParse(record.operation).success
    ? record.operation
    : "other";
  defer(
    (async () => {
      const agent = await pseudonym(env, "agent", record.agentId);
      dataset.writeDataPoint({
        indexes: [agent],
        blobs: [
          record.recordType,
          operation,
          operationCapability(operation),
          record.outcome,
          errorCode(record.outcome, record.error),
          record.client ?? "",
          record.agentKind ?? "",
          record.executionMode,
        ],
        doubles: [Math.max(0, record.durationMs)],
      });
    })()
  );
}

/** Direct `files.read` on a folder is retried as `files.list`; queued jobs fail directly. */
function skipped(record: OperationRecord) {
  return (
    record.recordType === "direct_call" &&
    record.operation === "files.read" &&
    record.error === "regular_file_required"
  );
}

/** Polls, transfer bookkeeping, and acknowledgements aren't work done for the person. */
const notWork = new Set(["shell.read", "shell.status", "shell.list"]);
export function isWork(record: OperationRecord): boolean {
  if (record.outcome !== "completed" || notWork.has(record.operation)) {
    return false;
  }
  return (
    record.recordType !== "direct_call" || !record.operation.startsWith("bulk.")
  );
}

/** Records a call the Worker refused before it reached the computer. */
export function recordRefusal(
  env: Env,
  actor: Actor,
  call: { operation: string; mode: ExecutionMode },
  error: unknown
): void {
  let code = "failed";
  if (error instanceof ApiError) {
    code = error.message;
  } else if (error instanceof z.ZodError) {
    code = "invalid_input";
  }
  recordOperation(env, {
    agentId: actor.agentId,
    recordType: "call_refused",
    operation: call.operation,
    outcome: "failed",
    error: code,
    client: actor.client ?? null,
    agentKind: agentKindLabel(actor.kind),
    executionMode: call.mode,
    durationMs: 0,
  });
}
