import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  lt,
  lte,
  notInArray,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { parseCallId } from "../../shared/handle";
import type { OperationProgress } from "../../shared/protocol";
import type { CallTelemetry } from "../analytics/operations";
import type { callDatabase } from "../db/call-client";
import { calls, jobResults, jobs } from "../db/call-schema";
import { sanitizeErrorCode } from "../events/catalog";
import type { EventOutbox } from "../events/outbox";
import {
  resultRetentionMs,
  staleDispatchMs,
  terminalCheckMs,
  terminalResultRetentionMs,
} from "./timings";

type CallDatabase = ReturnType<typeof callDatabase>;
export type Job = typeof jobs.$inferSelect;
export type JobStatus = Job["status"];

/**
 * Allowed job moves. Only queued and running jobs can move; every other
 * status is final. `JobStore.move` is the only writer of a job's status.
 */
export const jobMoves = {
  queued: ["running", "cancelled", "expired", "failed"],
  running: [
    "running",
    "queued",
    "completed",
    "failed",
    "outcome_unknown",
    "expired",
  ],
} as const;
type ActiveStatus = keyof typeof jobMoves;
const activeStatuses: ActiveStatus[] = ["queued", "running"];

export function isActive(status: JobStatus): status is ActiveStatus {
  return status === "queued" || status === "running";
}

/** Per-computer admission caps. Each active job reserves a full-size result. */
const maxActiveJobs = 32;
const maxStoredBytes = 64 * 1024 * 1024;
/** A reply up to this size stays in SQLite, under its 2 MB row limit; larger goes to R2. */
export const inlineResultBytes = 1_900_000;
const reservedBytes = inlineResultBytes + 1024;

export type Admission =
  | "queued"
  | "duplicate"
  | "queue_full"
  | "job_storage_full";

export interface NewJob {
  id: string;
  agentId: string;
  grantId: string;
  operation: string;
  /** JSON, already size-checked. */
  args: string;
  expiresAt: number;
  origin: string | null;
  /** Optional so brokers keep accepting jobs from a Worker that predates it. */
  telemetry?: CallTelemetry;
}

export interface JobFields {
  args?: string | null;
  error?: string | null;
  progress?: OperationProgress | null;
  dispatched_at?: Date | null;
}

/** A final reply: inline JSON, or in R2 under `job-results/<id>`. */
export interface StoredResult {
  reply: string | null;
  inR2: boolean;
}

const jobSummaryColumns = {
  id: jobs.id,
  operation: jobs.operation,
  status: jobs.status,
  progress: jobs.progress,
  error: jobs.error,
  submitted_at: jobs.submitted_at,
  updated_at: jobs.updated_at,
  expires_at: jobs.expires_at,
};

type JobSummaryRow = Pick<Job, keyof typeof jobSummaryColumns>;

function toJobSummary(job: JobSummaryRow) {
  return {
    id: job.id,
    operation: job.operation,
    status: job.status,
    progress: job.progress,
    error: job.error,
    submittedAt: job.submitted_at,
    updatedAt: job.updated_at,
    expiresAt: job.expires_at,
  };
}

export type JobSummary = ReturnType<typeof toJobSummary>;

/** What the Worker sees of a job. Arguments never leave the broker. */
export interface JobView extends JobSummary {
  /** The final reply as JSON. Encoded so it crosses RPC unchanged. */
  reply: string | null;
  inR2: boolean;
}

export function resultKey(id: string): string {
  return `job-results/${id}`;
}

/** One computer's jobs, in its broker's SQLite. Synchronous: the broker is single-threaded. */
/** A job that just reached a final status. */
export type SettledJob = Pick<
  Job,
  "id" | "agent_id" | "operation" | "error" | "submitted_at" | "mode"
> & { status: JobStatus };

export class JobStore {
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly db: CallDatabase;
  private readonly onSettled: (job: SettledJob) => void;
  private readonly outbox?: EventOutbox;

  constructor(
    db: CallDatabase,
    onSettled: (job: SettledJob) => void = () => {},
    outbox?: EventOutbox
  ) {
    this.db = db;
    this.onSettled = onSettled;
    this.outbox = outbox;
  }

  get(id: string): Job | undefined {
    return this.db.select().from(jobs).where(eq(jobs.id, id)).get();
  }

  private ownedSummary(id: string, agentId: string): JobSummaryRow | undefined {
    return this.db
      .select(jobSummaryColumns)
      .from(jobs)
      .where(and(eq(jobs.id, id), eq(jobs.agent_id, agentId)))
      .get();
  }

  /** Admits a queued job and its call-log row together, or says why not. */
  admit(job: NewJob): Admission {
    return this.db.transaction(() => {
      if (this.db.select().from(calls).where(eq(calls.id, job.id)).get()) {
        return "duplicate";
      }
      const room = this.room();
      if (room !== "ok") {
        return room;
      }
      const now = new Date();
      this.db
        .insert(calls)
        .values({
          id: job.id,
          agent_id: job.agentId,
          operation: job.operation,
          kind: "job",
          started_at: now,
        })
        .run();
      this.db
        .insert(jobs)
        .values({
          id: job.id,
          agent_id: job.agentId,
          grant_id: job.grantId,
          operation: job.operation,
          args: job.args,
          status: "queued",
          origin: job.origin,
          submitted_at: now,
          updated_at: now,
          expires_at: new Date(job.expiresAt),
          retain_until: new Date(job.expiresAt + resultRetentionMs),
        })
        .run();
      return "queued";
    });
  }

  /**
   * Turns a direct call that is still running into a job. False when there
   * is no room; the caller then keeps waiting for the reply itself.
   */
  adopt(call: {
    id: string;
    agentId: string;
    grantId: string;
    operation: string;
    expiresAt: number;
    progress?: OperationProgress;
  }): boolean {
    return this.db.transaction(() => {
      if (this.room() !== "ok") {
        return false;
      }
      const now = new Date();
      this.db
        .insert(jobs)
        .values({
          id: call.id,
          agent_id: call.agentId,
          grant_id: call.grantId,
          operation: call.operation,
          status: "running",
          mode: "direct",
          progress: call.progress ?? null,
          submitted_at: now,
          dispatched_at: now,
          updated_at: now,
          expires_at: new Date(call.expiresAt),
          retain_until: new Date(call.expiresAt + resultRetentionMs),
        })
        .run();
      this.db
        .update(calls)
        .set({ kind: "job", status: null })
        .where(eq(calls.id, call.id))
        .run();
      return true;
    });
  }

  private room(): "ok" | "queue_full" | "job_storage_full" {
    const active = this.db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(inArray(jobs.status, activeStatuses))
      .get();
    if ((active?.count ?? 0) >= maxActiveJobs) {
      return "queue_full";
    }
    const stored = this.db
      .select({
        bytes: sql<number>`coalesce(sum(CASE WHEN ${jobs.status} IN ('queued','running') THEN ${reservedBytes} ELSE max(coalesce(length(CAST(${jobs.args} AS BLOB)),0) + coalesce(length(CAST(${jobResults.reply} AS BLOB)),0), 1024) END), 0)`,
      })
      .from(jobs)
      .leftJoin(jobResults, eq(jobResults.job_id, jobs.id))
      .get();
    return (stored?.bytes ?? 0) + reservedBytes > maxStoredBytes
      ? "job_storage_full"
      : "ok";
  }

  /**
   * The only writer of `jobs.status`, and only from the expected status, so a
   * lost race changes nothing. A final move drops the arguments, stores the
   * result, extends retention and wakes anyone waiting.
   */
  move<From extends ActiveStatus>(
    id: string,
    from: From,
    to: (typeof jobMoves)[From][number],
    fields: JobFields = {},
    options: { result?: StoredResult; guard?: SQL } = {}
  ): boolean {
    const final = !isActive(to);
    const now = Date.now();
    const moved = this.db.transaction(() => {
      const changed = this.db
        .update(jobs)
        .set({
          ...fields,
          ...(final
            ? {
                args: null,
                retain_until: sql`max(${jobs.retain_until}, ${now} + CASE WHEN ${jobs.operation} = 'shell.exec' THEN ${terminalResultRetentionMs} ELSE ${resultRetentionMs} END)`,
              }
            : {}),
          status: to,
          updated_at: new Date(now),
        })
        .where(and(eq(jobs.id, id), eq(jobs.status, from), options.guard))
        .returning({
          id: jobs.id,
          agent_id: jobs.agent_id,
          grant_id: jobs.grant_id,
          operation: jobs.operation,
          error: jobs.error,
          submitted_at: jobs.submitted_at,
          mode: jobs.mode,
        })
        .get();
      if (changed && options.result) {
        this.db
          .insert(jobResults)
          .values({
            job_id: id,
            reply: options.result.reply,
            in_r2: options.result.inR2,
          })
          .run();
      }
      if (changed && final && this.outbox) {
        const deviceId = parseCallId(changed.id)?.deviceId ?? null;
        this.outbox.enqueue(
          changed.agent_id,
          {
            eventKey: `job.settled:${changed.id}`,
            type: "job.settled",
            connectionId: changed.grant_id,
            deviceId,
            occurredAt: now,
            data: {
              deviceId,
              jobId: changed.id,
              operation: changed.operation,
              status: to,
              errorCode: sanitizeErrorCode(changed.error),
            },
          },
          now
        );
      }
      return changed;
    });
    if (moved && final) {
      this.wake(id);
      this.onSettled({ ...moved, status: to });
      this.outbox?.notify();
    }
    return moved !== undefined;
  }

  /** Delivery takes a queued job only before its deadline. */
  claim(id: string, now: number): boolean {
    return this.move(
      id,
      "queued",
      "running",
      { dispatched_at: new Date(now), args: null },
      { guard: gt(jobs.expires_at, new Date(now)) }
    );
  }

  /** Progress reaches only a running job; final states win races. */
  recordProgress(id: string, progress: OperationProgress): void {
    this.move(id, "running", "running", { progress });
  }

  /** Applies a job's own deadlines. True when it moved. */
  settleOverdue(
    job: Pick<Job, "id" | "status" | "expires_at" | "operation" | "updated_at">,
    now: number
  ): boolean {
    if (job.status === "queued" && job.expires_at.getTime() <= now) {
      return this.move(job.id, "queued", "expired", { error: "job_expired" });
    }
    if (
      job.status === "running" &&
      job.operation !== "shell.exec" &&
      job.updated_at.getTime() <= now - staleDispatchMs
    ) {
      return this.move(job.id, "running", "outcome_unknown", {
        error: "outcome_unknown",
      });
    }
    return false;
  }

  /** Expires queued work past its deadline and gives up on silent dispatches. */
  settleAllOverdue(now: number): void {
    const due = this.db
      .select()
      .from(jobs)
      .where(
        and(
          inArray(jobs.status, activeStatuses),
          sql`((${jobs.status} = 'queued' AND ${jobs.expires_at} <= ${now}) OR (${jobs.status} = 'running' AND ${jobs.operation} <> 'shell.exec' AND ${jobs.updated_at} <= ${now - staleDispatchMs}))`
        )
      )
      .all();
    for (const job of due) {
      this.settleOverdue(job, now);
    }
  }

  /** Queued commands whose connection is due a check. */
  terminalsDue(now: number): Job[] {
    return this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.status, "running"),
          eq(jobs.operation, "shell.exec"),
          lte(jobs.updated_at, new Date(now - terminalCheckMs))
        )
      )
      .all();
  }

  nextQueued(): Job | undefined {
    return this.db
      .select()
      .from(jobs)
      .where(eq(jobs.status, "queued"))
      .orderBy(asc(jobs.submitted_at))
      .limit(1)
      .get();
  }

  dispatchedBefore(time: number): Job[] {
    return this.db
      .select()
      .from(jobs)
      .where(
        and(eq(jobs.status, "running"), lt(jobs.dispatched_at, new Date(time)))
      )
      .all();
  }

  hasActive(): boolean {
    return (
      this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(inArray(jobs.status, activeStatuses))
        .limit(1)
        .get() !== undefined
    );
  }

  hasQueued(): boolean {
    return (
      this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(eq(jobs.status, "queued"))
        .limit(1)
        .get() !== undefined
    );
  }

  hasR2Result(id: string): boolean {
    return (
      this.db
        .select({ inR2: jobResults.in_r2 })
        .from(jobResults)
        .where(eq(jobResults.job_id, id))
        .get()?.inR2 === true
    );
  }

  view(id: string, agentId: string, includeReply = true): JobView | null {
    const now = Date.now();
    const job = this.ownedSummary(id, agentId);
    if (!job) {
      return null;
    }
    const current = this.settleOverdue(job, now)
      ? this.ownedSummary(id, agentId)
      : job;
    return current ? this.toView(current, includeReply) : null;
  }

  private toView(job: JobSummaryRow, includeReply: boolean): JobView {
    const result =
      includeReply && !isActive(job.status)
        ? this.db
            .select({ reply: jobResults.reply, inR2: jobResults.in_r2 })
            .from(jobResults)
            .where(eq(jobResults.job_id, job.id))
            .get()
        : undefined;
    return {
      ...toJobSummary(job),
      reply: result?.reply ?? null,
      inR2: result?.inR2 ?? false,
    };
  }

  /** Waits until the job is final or `waitMs` passes. */
  async waitFinal(
    id: string,
    agentId: string,
    waitMs: number
  ): Promise<JobView | null> {
    const first = this.view(id, agentId);
    if (!first || !isActive(first.status) || waitMs <= 0) {
      return first;
    }
    await new Promise<void>((resolve) => {
      const waiting = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, waiting);
      const done = () => {
        clearTimeout(timer);
        waiting.delete(done);
        if (waiting.size === 0) {
          this.waiters.delete(id);
        }
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      waiting.add(done);
    });
    return this.view(id, agentId);
  }

  private wake(id: string): void {
    for (const done of this.waiters.get(id) ?? []) {
      done();
    }
  }

  listForAgent(agentId: string): JobSummary[] {
    return this.db
      .select(jobSummaryColumns)
      .from(jobs)
      .where(eq(jobs.agent_id, agentId))
      .orderBy(desc(jobs.submitted_at))
      .limit(100)
      .all()
      .map(toJobSummary);
  }

  /** Finished jobs past retention, oldest first. */
  expired(now: number, limit = 100): { id: string; inR2: boolean }[] {
    return this.db
      .select({ id: jobs.id, inR2: jobResults.in_r2 })
      .from(jobs)
      .leftJoin(jobResults, eq(jobResults.job_id, jobs.id))
      .where(
        and(
          lte(jobs.retain_until, new Date(now)),
          notInArray(jobs.status, activeStatuses)
        )
      )
      .orderBy(asc(jobs.retain_until))
      .limit(limit)
      .all()
      .map((row) => ({ id: row.id, inR2: row.inR2 ?? false }));
  }

  /** Deletes a retained job. Its final status moves to the call log, which outlives it. */
  forget(id: string, now: number): void {
    this.db.transaction(() => {
      const job = this.db
        .select({ status: jobs.status, updated_at: jobs.updated_at })
        .from(jobs)
        .where(
          and(
            eq(jobs.id, id),
            lte(jobs.retain_until, new Date(now)),
            notInArray(jobs.status, activeStatuses)
          )
        )
        .get();
      if (!job) {
        return;
      }
      this.db
        .update(calls)
        .set({ status: job.status, finished_at: job.updated_at })
        .where(eq(calls.id, id))
        .run();
      this.db.delete(jobs).where(eq(jobs.id, id)).run();
    });
  }

  clear(): void {
    this.db.delete(jobs).run();
  }

  /**
   * The earliest time a job needs the broker's alarm: a queued deadline, a
   * dispatch going stale, a queued command's connection check, or a finished
   * result's retention. `drainAt` is when queued work can next be delivered,
   * or null when it can't be now.
   */
  nextDue(drainAt: number | null, pruneAfter = 0): number | null {
    const active = this.db
      .select({
        expires: sql<
          number | null
        >`min(CASE WHEN ${jobs.status} = 'queued' THEN ${jobs.expires_at} END)`,
        stale: sql<
          number | null
        >`min(CASE WHEN ${jobs.status} = 'running' AND ${jobs.operation} <> 'shell.exec' THEN ${jobs.updated_at} END)`,
        terminal: sql<
          number | null
        >`min(CASE WHEN ${jobs.status} = 'running' AND ${jobs.operation} = 'shell.exec' THEN ${jobs.updated_at} END)`,
        queued: sql<number>`count(CASE WHEN ${jobs.status} = 'queued' THEN 1 END)`,
      })
      .from(jobs)
      .where(inArray(jobs.status, activeStatuses))
      .get();
    const retained = this.db
      .select({ at: sql<number | null>`min(${jobs.retain_until})` })
      .from(jobs)
      .where(notInArray(jobs.status, activeStatuses))
      .get();
    const times = [
      active?.expires,
      offsetTime(active?.stale, staleDispatchMs),
      offsetTime(active?.terminal, terminalCheckMs),
      active?.queued ? drainAt : null,
      clampMin(retained?.at, pruneAfter),
    ].filter((time): time is number => typeof time === "number");
    return times.length ? Math.min(...times) : null;
  }

  grantOf(id: string): string | null {
    return (
      this.db
        .select({ grant: jobs.grant_id })
        .from(jobs)
        .where(eq(jobs.id, id))
        .get()?.grant ?? null
    );
  }
}

function offsetTime(base: number | null | undefined, offset: number) {
  return base == null ? null : base + offset;
}
function clampMin(value: number | null | undefined, floor: number) {
  return value == null ? null : Math.max(value, floor);
}
