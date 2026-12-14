import { join } from "node:path";

import { operations } from "../shared/operations";
import type { HelperCall, OperationReply } from "../shared/protocol";
import { beginWork } from "./activity";
import { checkApproval } from "./approvals";
import { ResultJournal, pastDeadline } from "./journal";
import { operate } from "./operations";
import { stateDir, stringOf } from "./state";
import type { Config } from "./state";
import { execSession } from "./terminal/sessions";
import { transferFailure } from "./transfers";

const journal = new ResultJournal(join(stateDir, "results"));
let active = 0;
export async function queuedReplies(): Promise<OperationReply[]> {
  return await journal.queuedReplies();
}
export async function confirmDelivery(id: string): Promise<void> {
  await journal.confirmDelivery(id);
}
export function startJournalCleanup(): void {
  const timer = setInterval(() => {
    void journal.cleanup().catch((error: unknown) => {
      console.error("journal_cleanup_failed", error);
    });
  }, 60 * 60_000);
  timer.unref();
}
/** Receipt is persisted before any work; resolution only reads that receipt. */
export async function deliver(
  call: HelperCall,
  config: Config
): Promise<OperationReply> {
  try {
    // Every agent call carries the Worker's policy; the helper checks it
    // against what was approved at this machine before anything else.
    if (!call.policy) {
      throw new Error(
        call.operation === "request.resolve"
          ? "resolution_policy_required"
          : "permission_required"
      );
    }
    await checkApproval(call.policy);
    if (call.operation === "request.resolve") {
      return {
        id: call.id,
        ok: true,
        result: await journal.resolve(
          stringOf(call.args.requestId, "request_id"),
          call.policy.authority,
          call.policy.permissions,
          typeof call.args.operation === "string"
            ? call.args.operation
            : undefined
        ),
      };
    }
    if (active >= 64) {
      return { id: call.id, ok: false, error: "device_busy" };
    }
    const finish = beginWork();
    if (!finish) {
      return { id: call.id, ok: false, error: "device_busy" };
    }
    active++;
    try {
      return await execute(call, config);
    } finally {
      active--;
      finish();
    }
  } catch (error) {
    return {
      id: call.id,
      ok: false,
      error: call.operation.startsWith("bulk.")
        ? transferFailure(error)
        : error instanceof Error
          ? error.message
          : "delivery_failed",
    };
  }
}
/**
 * Calls that may change something get a receipt before they run, so resolve
 * can report their outcome. Checks that change nothing skip it: resolving one
 * reports `unknown`, and running it again is harmless.
 */
function needsReceipt(call: HelperCall): boolean {
  const definition = Object.entries(operations).find(
    ([name]) => name === call.operation
  )?.[1];
  if (!definition || definition.readOnly) {
    return false;
  }
  // An upload's destination check, before any bytes are sent.
  if (call.operation === "bulk.upload" && call.args.transferId === undefined) {
    return false;
  }
  return !(
    call.operation === "browser.call" && call.args.name === "profiles/list"
  );
}

async function execute(
  call: HelperCall,
  config: Config
): Promise<OperationReply> {
  const refused = { id: call.id, ok: false, error: "deadline_expired" };
  const journaled = needsReceipt(call);
  // Mutating calls record the refusal so resolve can report it.
  const admitted = journaled
    ? (await journal.receive(call)) === "running"
    : !pastDeadline(call);
  if (!admitted) {
    return refused;
  }
  const reply = await operate(
    call,
    config,
    async (input) =>
      await execSession(
        input,
        async (sessionId) =>
          await journal.transition(call.id, "running", {
            id: call.id,
            ok: true,
            result: { sessionId, status: "running" },
          })
      )
  );
  try {
    if (journaled) {
      await journal.transition(call.id, "finished", reply);
    }
  } catch {
    return { id: call.id, ok: false, error: "outcome_unknown" };
  }
  return reply;
}
