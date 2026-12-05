import { eq } from "drizzle-orm";

import { operationCapability } from "../../shared/permissions";
import { agentKindLabel, clientLabel } from "../../shared/product-events";
import type { callDatabase } from "../db/call-client";
import { agentActivity } from "../db/call-schema";
import { track } from "./analytics";
import type { Milestone } from "./analytics";
import { isWork, recordOperation } from "./operations";
import type { CallTelemetry, OperationRecord } from "./operations";

type CallDatabase = ReturnType<typeof callDatabase>;
type Defer = (promise: Promise<unknown>) => void;
type Settled = Omit<OperationRecord, "client" | "agentKind">;

/** Remembers the labels of the agent's latest call, for work that settles later. */
export function noteAgent(
  db: CallDatabase,
  agentId: string,
  telemetry: CallTelemetry
): void {
  const labels = {
    grant_id: telemetry.grantId,
    approved_at:
      telemetry.approvedAt === null ? null : new Date(telemetry.approvedAt),
    client: telemetry.client,
    agent_kind: telemetry.agentKind,
  };
  db.insert(agentActivity)
    .values({ agent_id: agentId, ...labels })
    .onConflictDoUpdate({ target: agentActivity.agent_id, set: labels })
    .run();
}

/** Records a settled call, job or transfer, and any milestone it earns. */
export function reportOperation(
  env: Env,
  db: CallDatabase,
  settled: Settled,
  defer: Defer
): void {
  const row = db
    .select()
    .from(agentActivity)
    .where(eq(agentActivity.agent_id, settled.agentId))
    .get();
  const record: OperationRecord = {
    ...settled,
    client: row ? clientLabel(row.client) : null,
    agentKind: row ? agentKindLabel(row.agent_kind) : null,
  };
  recordOperation(env, record, defer);
  if (row && isWork(record)) {
    track(env, workMilestones(db, row, record), defer);
  }
}

/** First work per connection and one active day per UTC day, each marked once. */
function workMilestones(
  db: CallDatabase,
  row: typeof agentActivity.$inferSelect,
  record: OperationRecord,
  now = Date.now()
): Milestone[] {
  const day = Math.floor(now / 86_400_000);
  const first = row.first_work_grant_id !== row.grant_id;
  const newDay = row.active_day !== day;
  if (!first && !newDay) {
    return [];
  }
  db.update(agentActivity)
    .set({ first_work_grant_id: row.grant_id, active_day: day })
    .where(eq(agentActivity.agent_id, row.agent_id))
    .run();
  const capability = operationCapability(record.operation);
  const milestones: Milestone[] = [];
  if (first) {
    milestones.push({
      purpose: "agent",
      id: row.agent_id,
      data: {
        event: "first_work_completed",
        capability,
        execution_mode: record.executionMode,
        time_since_approval_sec: row.approved_at
          ? Math.round((now - row.approved_at.getTime()) / 1000)
          : null,
      },
    });
  }
  if (newDay) {
    milestones.push({
      purpose: "agent",
      id: row.agent_id,
      data: {
        event: "agent_active_day",
        capability,
        agent_kind: agentKindLabel(row.agent_kind),
        client: clientLabel(row.client),
      },
    });
  }
  return milestones;
}
