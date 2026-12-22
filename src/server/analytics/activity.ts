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
type ActivityRow = typeof agentActivity.$inferSelect;

/**
 * Per agent on one computer: the labels of its latest call, for work that
 * settles later, and the once-only milestone markers. SQLite holds the truth
 * so a broker that wakes from hibernation never repeats a milestone; this
 * write-through cache keeps everyday calls from reading or rewriting it.
 */
export class AgentActivity {
  private readonly db: CallDatabase;
  /** Rows read since the broker woke; null when the agent has none. */
  private readonly rows = new Map<string, ActivityRow | null>();

  constructor(db: CallDatabase) {
    this.db = db;
  }

  private row(agentId: string): ActivityRow | null {
    const cached = this.rows.get(agentId);
    if (cached !== undefined) {
      return cached;
    }
    const row =
      this.db
        .select()
        .from(agentActivity)
        .where(eq(agentActivity.agent_id, agentId))
        .get() ?? null;
    this.rows.set(agentId, row);
    return row;
  }

  /** Remembers the labels of the agent's latest call. Writes only when they change. */
  note(agentId: string, telemetry: CallTelemetry): void {
    const labels = {
      grant_id: telemetry.grantId,
      approved_at:
        telemetry.approvedAt === null ? null : new Date(telemetry.approvedAt),
      client: telemetry.client,
      agent_kind: telemetry.agentKind,
    };
    const current = this.row(agentId);
    if (current && sameLabels(current, labels)) {
      return;
    }
    this.db
      .insert(agentActivity)
      .values({ agent_id: agentId, ...labels })
      .onConflictDoUpdate({ target: agentActivity.agent_id, set: labels })
      .run();
    this.rows.set(agentId, {
      agent_id: agentId,
      first_work_grant_id: current?.first_work_grant_id ?? null,
      active_day: current?.active_day ?? null,
      ...labels,
    });
  }

  /** Records a settled call, job or transfer, and any milestone it earns. */
  report(env: Env, settled: Settled, defer: Defer): void {
    const row = this.row(settled.agentId);
    const record: OperationRecord = {
      ...settled,
      client: row ? clientLabel(row.client) : null,
      agentKind: row ? agentKindLabel(row.agent_kind) : null,
    };
    recordOperation(env, record, defer);
    if (row && isWork(record)) {
      track(env, this.milestones(row, record), defer);
    }
  }

  /** Forgets every agent, when the computer is removed. */
  clear(): void {
    this.db.delete(agentActivity).run();
    this.rows.clear();
  }

  /** First work per connection and one active day per UTC day, each marked once. */
  private milestones(
    row: ActivityRow,
    record: OperationRecord,
    now = Date.now()
  ): Milestone[] {
    const day = Math.floor(now / 86_400_000);
    const first = row.first_work_grant_id !== row.grant_id;
    const newDay = row.active_day !== day;
    if (!first && !newDay) {
      return [];
    }
    this.db
      .update(agentActivity)
      .set({ first_work_grant_id: row.grant_id, active_day: day })
      .where(eq(agentActivity.agent_id, row.agent_id))
      .run();
    this.rows.set(row.agent_id, {
      ...row,
      first_work_grant_id: row.grant_id,
      active_day: day,
    });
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
}

function sameLabels(
  row: ActivityRow,
  labels: Pick<
    ActivityRow,
    "grant_id" | "approved_at" | "client" | "agent_kind"
  >
): boolean {
  return (
    row.grant_id === labels.grant_id &&
    row.approved_at?.getTime() === labels.approved_at?.getTime() &&
    row.client === labels.client &&
    row.agent_kind === labels.agent_kind
  );
}
