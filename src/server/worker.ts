import { DurableObject } from "cloudflare:workers";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import { ApiError } from "../shared/api-error";
import type { ExtensionConnection } from "../shared/extensions";
import { isJournaledCall } from "../shared/operations";
import {
  helperProtocolVersion,
  operationReplySchema,
} from "../shared/protocol";
import type {
  AccessPolicy,
  Invocation,
  HelperUpdateRequired,
  OperationProgress,
  OperationReply as Reply,
} from "../shared/protocol";
import { helperUpgradeNext } from "../shared/readiness";
import { requireOperation } from "./agents/policy";
import { AgentActivity } from "./analytics/activity";
import { callOutcome } from "./analytics/operations";
import type { CallTelemetry, OperationRecord } from "./analytics/operations";
import { dispatchTransfer } from "./bulk/dispatch";
import {
  expireTransfers,
  releaseComputerTransfers,
  transferOperation,
} from "./bulk/status";
import { TransferStore } from "./bulk/store";
import type {
  MovableStatus,
  NewTransfer,
  PartCheck,
  SettledTransfer,
  StagingCheck,
  TransferEnd,
  TransferFields,
  TransferPart,
  TransferRead,
  TransferView,
  transferMoves,
} from "./bulk/store";
import { describeTransfer } from "./bulk/transfers";
import type { CallCursor, CallRow } from "./calls";
import { cleanupConnectionLimits } from "./connections/connect";
import {
  extensionRows,
  extensionsForDevice,
  extensionsQuery,
} from "./connections/extensions";
import { callDatabase, migrateCalls } from "./db/call-client";
import { calls, jobs } from "./db/call-schema";
import { database } from "./db/client";
import { connections, devices } from "./db/schema";
import type { PendingEvent } from "./events/catalog";
import { EventOutbox } from "./events/outbox";
import { cleanupFeedback } from "./feedback";
import { failure, hash, randomToken } from "./http";
import {
  checkTerminalJobs,
  deleteStoredResults,
  drainJobs,
  pruneJobs,
  queuedCallUndelivered,
  reconcileJobs,
  settleJob,
} from "./jobs/dispatch";
import { jobHandleReply } from "./jobs/handle";
import { JobStore } from "./jobs/store";
import type {
  Admission,
  JobSummary,
  JobView,
  NewJob,
  SettledJob,
} from "./jobs/store";
import {
  callRetentionMs,
  directAnswerFor,
  nextJobMs,
  pruneRetryMs,
  recoveryAlarmMs,
  replyTimeoutMs,
  undeliveredRetryMs,
  waitChunkMs,
} from "./jobs/timings";
import { cleanupOAuth } from "./oauth/oauth";
import { createRouter } from "./router";

export { AgentEvents } from "./events/agent-events";

const app = createRouter();
export default {
  async scheduled(_event: ScheduledController, env: WorkerEnv): Promise<void> {
    const results = await Promise.allSettled([
      cleanupConnectionLimits(env),
      cleanupOAuth(env),
      cleanupFeedback(env),
    ]);
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected) {
      throw new Error("Scheduled cleanup failed", { cause: rejected.reason });
    }
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    return await app.fetch(request, env);
  },
} satisfies ExportedHandler<WorkerEnv>;

interface PendingReply {
  socket: WebSocket;
  journaled: boolean;
  resolve: (reply: Reply) => void;
  timeout: ReturnType<typeof setTimeout>;
  progress?: OperationProgress;
  /** Called when the helper reports a macOS privacy prompt may be open. */
  onWaitingOnPerson?: () => void;
  /**
   * The ID belongs to a job: queued work being delivered, or a direct call
   * adopted while running. Only then do replies and progress touch the job
   * store; direct calls and unlogged reads skip it.
   */
  job?: boolean;
  /** The socket already stored the result before acknowledging it. */
  settled?: boolean;
}

/** Retention cleanup of the call log runs at most this often per wake. */
const callPruneIntervalMs = 60 * 60 * 1000;
const callPruneBatch = 100;

const callStatus = sql<
  string | null
>`coalesce(${jobs.status}, ${calls.status})`.as("status");
const callFinishedAt = sql<
  number | null
>`CASE WHEN ${jobs.id} IS NULL THEN ${calls.finished_at} WHEN ${jobs.status} IN ('queued','running') THEN NULL ELSE ${jobs.updated_at} END`.as(
  "finished_at"
);

export class DeviceConnection extends DurableObject<WorkerEnv> {
  private readonly pending = new Map<string, PendingReply>();
  private readonly callDb: ReturnType<typeof callDatabase>;
  private readonly outbox: EventOutbox;
  private readonly jobs: JobStore;
  private readonly transfers: TransferStore;
  private readonly activity: AgentActivity;
  /** The call log is next pruned at or after this time. */
  private callPruneAt = 0;
  private outboxFlushing: Promise<void> | null = null;
  /** A drain is delivering queued jobs, one at a time. */
  private draining = false;
  /** After the helper refused delivery, queued work waits until this time. */
  private drainAfter = 0;
  /** After a retention cleanup failure, pruning waits until this time. */
  private pruneAfter = 0;
  /** The run sending queued transfers to the helper, while one runs. */
  private transferDrain: Promise<void> | null = null;
  /** After the helper didn't take a transfer, the queue retries at this time. */
  private transferRetryAt: number | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.callDb = callDatabase(ctx.storage);
    this.activity = new AgentActivity(this.callDb);
    this.outbox = new EventOutbox(this.callDb, () => {
      this.kickOutbox();
    });
    this.jobs = new JobStore(
      this.callDb,
      (job) => {
        this.jobSettled(job);
      },
      this.outbox
    );
    this.transfers = new TransferStore(
      this.callDb,
      (transfer) => {
        this.transferSettled(transfer);
      },
      this.outbox
    );
    void ctx.blockConcurrencyWhile(async () => {
      migrateCalls(ctx.storage);
    });
  }

  private kickOutbox(): void {
    this.ctx.waitUntil(
      this.flushOutbox().catch((error: unknown) => {
        console.error("event_outbox_flush_failed", error);
      })
    );
  }

  /** Pushes pending outbox events to AgentEvents and deletes them on ack. */
  async flushOutbox(): Promise<void> {
    this.outboxFlushing ??= this.runOutboxFlush().finally(() => {
      this.outboxFlushing = null;
    });
    await this.outboxFlushing;
  }

  private async runOutboxFlush(): Promise<void> {
    const now = Date.now();
    this.outbox.prune(now);
    const rows = this.outbox.due(now);
    if (rows.length === 0) {
      return;
    }
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload_json) as PendingEvent;
        await this.env.AGENT_EVENTS.getByName(row.agent_id).emit(payload);
        this.outbox.ack(row.event_key);
      } catch {
        this.outbox.retry(row.event_key, row.attempts, Date.now());
      }
    }
    await this.scheduleNextAlarm();
  }

  /**
   * Deletes up to 100 call-log rows past retention, hourly once caught up. Reads
   * hide expired rows on their own, so pruning only reclaims space. A row
   * whose job is still kept stays: it reserves that job's ID.
   */
  private pruneCalls(now = Date.now()): void {
    if (now < this.callPruneAt) {
      return;
    }
    const expired = this.callDb
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(
          lt(calls.started_at, new Date(now - callRetentionMs)),
          notExists(
            this.callDb
              .select({ id: jobs.id })
              .from(jobs)
              .where(eq(jobs.id, calls.id))
          )
        )
      )
      .limit(callPruneBatch);
    const deleted = this.callDb
      .delete(calls)
      .where(inArray(calls.id, expired))
      .returning({ id: calls.id })
      .all().length;
    // A full batch may leave more behind, so the next call continues.
    if (deleted < callPruneBatch) {
      this.callPruneAt = now + callPruneIntervalMs;
    }
  }

  private report(record: Omit<OperationRecord, "client" | "agentKind">) {
    this.activity.report(this.env, record, (promise) => {
      this.ctx.waitUntil(promise);
    });
  }

  private jobSettled(job: SettledJob): void {
    if (job.status === "queued" || job.status === "running") {
      return;
    }
    this.report({
      agentId: job.agent_id,
      recordType: "job_terminal",
      operation: job.operation,
      outcome: job.status,
      error: job.error,
      executionMode: job.mode,
      durationMs: Date.now() - job.submitted_at.getTime(),
    });
  }

  private transferSettled(transfer: SettledTransfer): void {
    this.report({
      agentId: transfer.agent_id,
      recordType: "transfer_terminal",
      operation: `bulk.${transfer.direction}`,
      outcome: transfer.status,
      error: transfer.error,
      executionMode: "queued",
      durationMs: Date.now() - transfer.created_at.getTime(),
    });
  }

  /** Admits a direct call's ID. False when any call already used it. */
  reserveCall(
    id: string,
    agentId: string,
    operation: string,
    telemetry?: CallTelemetry
  ): boolean {
    this.pruneCalls();
    const admitted =
      this.callDb
        .insert(calls)
        .values({
          id,
          agent_id: agentId,
          operation,
          kind: "direct",
          status: "pending",
          started_at: new Date(),
        })
        .onConflictDoNothing()
        .returning({ id: calls.id })
        .get() !== undefined;
    // Labels change only for a call that was admitted, never for a duplicate.
    if (admitted && telemetry) {
      this.activity.note(agentId, telemetry);
    }
    return admitted;
  }

  /** Records a direct call's outcome. A job's status belongs to the job. */
  finishCall(id: string, status: string): void {
    const direct = and(eq(calls.id, id), eq(calls.kind, "direct"));
    const finished_at = new Date();
    const call = this.callDb
      .update(calls)
      .set({ status, finished_at })
      .where(and(direct, eq(calls.status, "pending")))
      .returning({
        agent_id: calls.agent_id,
        operation: calls.operation,
        started_at: calls.started_at,
      })
      .get();
    if (!call) {
      // A later recovery can settle an uncertain call again; it counts once.
      this.callDb
        .update(calls)
        .set({ status, finished_at })
        .where(and(direct, eq(calls.status, "outcome_unknown")))
        .run();
      return;
    }
    this.report({
      agentId: call.agent_id,
      recordType: "direct_call",
      operation: call.operation,
      outcome: callOutcome(status),
      error: status,
      executionMode: "direct",
      durationMs: Date.now() - call.started_at.getTime(),
    });
  }

  private callRows() {
    return this.callDb
      .select({
        id: calls.id,
        agent_id: calls.agent_id,
        operation: calls.operation,
        kind: calls.kind,
        status: callStatus,
        started_at: calls.started_at,
        finished_at: callFinishedAt,
      })
      .from(calls)
      .leftJoin(jobs, eq(jobs.id, calls.id));
  }

  getCall(id: string): CallRow | null {
    const row = this.callRows().where(eq(calls.id, id)).get();
    return row ? toCallRow(row) : null;
  }

  /**
   * The newest calls first, within retention. `before` continues an earlier
   * page: rows strictly older in (started_at, id) order.
   */
  listCalls(
    agentId: string | null,
    allowedAgents: string[] | null = null,
    limit = 100,
    before: CallCursor | null = null
  ): CallRow[] {
    const visibleFrom = new Date(Date.now() - callRetentionMs);
    return this.callRows()
      .where(
        and(
          gte(calls.started_at, visibleFrom),
          agentId === null ? undefined : eq(calls.agent_id, agentId),
          allowedAgents === null
            ? undefined
            : sql`${calls.agent_id} IN (SELECT value FROM json_each(${JSON.stringify(allowedAgents)}))`,
          before === null
            ? undefined
            : or(
                lt(calls.started_at, new Date(before.at)),
                and(
                  eq(calls.started_at, new Date(before.at)),
                  lt(calls.id, before.id)
                )
              )
        )
      )
      .orderBy(desc(calls.started_at), desc(calls.id))
      .limit(Math.max(1, Math.min(limit, 100)))
      .all()
      .map(toCallRow);
  }

  /** Forgets every call, job and transfer when the computer is removed. */
  async clearCalls(deviceId: string): Promise<void> {
    const uploads = this.transfers.withUploads();
    this.callDb.delete(calls).run();
    this.activity.clear();
    this.jobs.clear();
    this.transfers.clear();
    this.outbox.clear();
    await deleteStoredResults(this.env, deviceId);
    await releaseComputerTransfers(this.env, deviceId, uploads);
    await this.scheduleNextAlarm();
  }

  /** Adds a transfer unless staging is full; a queued export starts at once if it can. */
  async createTransfer(transfer: NewTransfer, maxBytes: number) {
    if (this.readiness() === "update_required") {
      return "helper_upgrade_required" as const;
    }
    const created = this.transfers.create(transfer, maxBytes);
    if (typeof created !== "string") {
      await this.transferChanged();
    }
    return created;
  }

  /** Check progress, issue a ready download link and record the call in one trip. */
  async pollTransfer(
    id: string,
    agentId: string,
    transferId: string,
    policy: AccessPolicy,
    origin: string,
    telemetry: CallTelemetry
  ) {
    if (!this.reserveCall(id, agentId, "bulk.status", telemetry)) {
      return { error: "duplicate_request_id", status: 409 } as const;
    }
    try {
      const transfer = this.getTransfer(transferId, "progress");
      if (!transfer || transfer.agent_id !== agentId) {
        throw new ApiError("transfer_not_found", 404);
      }
      requireOperation(policy, transferOperation(transfer));
      const result = await describeTransfer(this.env, transfer, origin, {
        policy,
        store: this.transfers,
      });
      this.finishCall(id, "completed");
      return { result };
    } catch (error) {
      if (error instanceof ApiError) {
        this.finishCall(id, error.message);
        return { error: error.message, status: error.status };
      }
      this.finishCall(id, "failed");
      throw error;
    }
  }

  getTransfer(
    id: string,
    read: TransferRead = "progress"
  ): TransferView | null {
    const view = this.transfers.view(this.transfers.get(id) ?? null, read);
    return read === "row" ? view : this.withQueueState(view);
  }

  async moveTransfer<From extends MovableStatus>(
    id: string,
    from: From,
    to: (typeof transferMoves)[From][number],
    fields: TransferFields
  ): Promise<boolean> {
    const moved = this.transfers.move(id, from, to, fields);
    if (moved) {
      await this.transferChanged();
    }
    return moved;
  }

  async endTransfer(
    id: string,
    status: TransferEnd,
    error: string | null
  ): Promise<boolean> {
    const ended = this.transfers.end(id, status, error);
    if (ended) {
      await this.transferChanged();
    }
    return ended;
  }

  async initializeTransfer(
    id: string,
    size: number,
    maxBytes: number
  ): Promise<StagingCheck | "transfer_already_initialized"> {
    const started = this.transfers.initialize(id, size, maxBytes);
    await this.scheduleNextAlarm();
    return started;
  }

  /**
   * Puts a delivery the helper couldn't finish back in the queue, keeping
   * its staged bytes, and retries it after a pause so a broken network
   * doesn't spin. False when it can no longer wait.
   */
  async retryTransferDelivery(id: string): Promise<boolean> {
    if (!this.transfers.retryDelivery(id)) {
      return false;
    }
    this.transferRetryAt = Date.now() + undeliveredRetryMs;
    await this.scheduleNextAlarm();
    return true;
  }

  /** A helper heartbeat for a transfer it is working on. */
  touchTransfer(id: string): TransferView | null {
    this.transfers.touch(id);
    return this.getTransfer(id, "row");
  }

  recordTransferPart(part: TransferPart): PartCheck {
    return this.transfers.recordPart(part);
  }

  transferParts(id: string): TransferPart[] {
    return this.transfers.parts(id);
  }

  issueTransferLink(id: string, tokenHash: string, expiresAt: number): void {
    this.transfers.issueLink(id, tokenHash, expiresAt);
  }

  checkTransferLink(id: string, tokenHash: string): boolean {
    return this.transfers.checkLink(id, tokenHash);
  }

  /**
   * Waits until the agent's export is downloadable or settled, at most
   * `waitMs`. Nothing moves a queued export while the computer is offline,
   * so that answers at once.
   */
  async waitTransfer(
    id: string,
    agentId: string,
    waitMs: number
  ): Promise<TransferView | null> {
    const stuck =
      this.transfers.get(id)?.status === "queued" &&
      this.readiness() !== "ready";
    return this.withQueueState(
      await this.transfers.waitReady(
        id,
        agentId,
        stuck ? 0 : Math.min(waitMs, waitChunkMs)
      )
    );
  }

  private withQueueState(view: TransferView | null): TransferView | null {
    if (view?.status !== "queued") {
      return view;
    }
    return {
      ...view,
      waitingFor:
        this.readiness() === "ready" ? "transfer_slot" : "computer_offline",
    };
  }

  /** Deadlines may have moved and a slot or queued work may have appeared. */
  private async transferChanged(): Promise<void> {
    await this.scheduleNextAlarm();
    if (this.transfers.hasQueued()) {
      this.ctx.waitUntil(this.startTransfers());
    }
  }

  /**
   * Sends queued transfers to the helper, oldest first, while it has a free
   * slot. One run at a time; a caller during a run shares it, and that run
   * picks up anything queued meanwhile.
   */
  async startTransfers(): Promise<void> {
    this.transferDrain ??= this.drainTransfers().finally(() => {
      this.transferDrain = null;
    });
    await this.transferDrain;
  }

  private async drainTransfers(): Promise<void> {
    try {
      while (this.readiness() === "ready") {
        const token = randomToken();
        const transfer = this.transfers.claimNext(await hash(token));
        if (!transfer) {
          return;
        }
        const sent = await dispatchTransfer(
          this.env,
          this.transfers,
          transfer,
          token,
          async (call) => await this.executeOperation(call)
        );
        if (sent === "not_taken") {
          this.transferRetryAt = Date.now() + undeliveredRetryMs;
          return;
        }
      }
    } catch (error) {
      console.error("transfer_drain_failed", error);
      this.transferRetryAt = Date.now() + undeliveredRetryMs;
    } finally {
      await this.scheduleNextAlarm();
    }
  }

  async executeLogged(
    invocation: Invocation,
    agentId: string,
    telemetry?: CallTelemetry
  ): Promise<string> {
    if (
      !this.reserveCall(invocation.id, agentId, invocation.operation, telemetry)
    ) {
      return JSON.stringify({
        id: invocation.id,
        ok: false,
        error: "duplicate_request_id",
      });
    }
    const encoded = await this.executeOperation(invocation);
    const reply = JSON.parse(encoded) as Reply;
    this.finishCall(invocation.id, replyStatus(reply));
    return encoded;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return failure("websocket_required", 426);
    }
    const { 0: client, 1: server } = new WebSocketPair();
    for (const old of this.ctx.getWebSockets()) {
      old.close(4001, "replaced");
    }
    this.ctx.acceptWebSocket(server);
    const connectedAt = Date.now();
    const deviceId = request.headers.get("X-Hither-Device");
    server.serializeAttachment({
      connectedAt,
      protocol: Number(request.headers.get("X-Hither-Protocol")),
    });
    if (this.readiness() === "update_required") {
      this.requestUpdate();
    }
    this.transferRetryAt = null;
    if (this.transfers.hasQueued()) {
      this.ctx.waitUntil(this.startTransfers());
    }
    if (this.jobs.hasActive()) {
      this.drainAfter = 0;
      await this.scheduleNextAlarm();
      this.ctx.waitUntil(
        this.reconcile(connectedAt).catch((error: unknown) => {
          console.error("job_reconciliation_failed", error);
        })
      );
    }
    if (deviceId) {
      await this.notifyExtensions(
        deviceId,
        request.headers.get("X-Hither-Extensions-Pending") === "1"
      );
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  private async reconcile(connectedAt: number): Promise<void> {
    const reconciled = await reconcileJobs(
      this.env,
      this.jobs,
      async (call) => await this.executeOperation(call),
      connectedAt
    );
    if (reconciled) {
      await this.scheduleNextAlarm();
    }
  }

  /**
   * Runs an online call and answers within its direct wait. A call still
   * running then becomes a job, which stores the reply when it
   * arrives. A possible macOS privacy prompt answers at once.
   */
  async runCall(
    invocation: Invocation,
    owner: {
      agentId: string;
      grantId: string;
      grantExpiresAt: number | null;
      telemetry?: CallTelemetry;
    }
  ): Promise<string> {
    const { id, operation } = invocation;
    if (!this.reserveCall(id, owner.agentId, operation, owner.telemetry)) {
      return JSON.stringify({ id, ok: false, error: "duplicate_request_id" });
    }
    let adopted = false;
    const work = this.executeOperation(invocation).then((encoded) => {
      if (!adopted) {
        this.finishCall(id, replyStatus(JSON.parse(encoded) as Reply));
      }
      return encoded;
    });
    const answered = await answerWithin(
      work,
      directAnswerFor(operation),
      this.waitingOnPerson(id)
    );
    if (answered !== null) {
      return answered;
    }
    const progress = this.pending.get(id)?.progress;
    adopted = this.jobs.adopt({
      id,
      agentId: owner.agentId,
      grantId: owner.grantId,
      operation,
      expiresAt: Math.min(
        invocation.deadline ?? Infinity,
        owner.grantExpiresAt ?? Infinity
      ),
      progress,
    });
    if (!adopted) {
      return await work;
    }
    const entry = this.pending.get(id);
    if (entry) {
      entry.job = true;
    }
    await this.scheduleNextAlarm();
    // A socket frame usually settled the job already; this covers replies
    // the broker made itself (a timeout, a dropped socket).
    this.ctx.waitUntil(
      work
        .then(async (encoded) => {
          if (entry?.settled) {
            return;
          }
          return await this.persistJobReply(JSON.parse(encoded) as Reply);
        })
        .catch((error: unknown) => {
          console.error("job_reply_store_failed", id, error);
        })
    );
    return JSON.stringify(jobHandleReply(id, progress));
  }

  private async waitingOnPerson(id: string): Promise<void> {
    await new Promise<void>((resolve) => {
      const entry = this.pending.get(id);
      if (entry?.progress?.status === "waiting_on_person") {
        resolve();
      } else if (entry) {
        entry.onWaitingOnPerson = resolve;
      }
    });
  }

  async queueJob(
    job: NewJob
  ): Promise<{ admission: Admission; online: boolean }> {
    this.pruneCalls();
    const admission = this.jobs.admit(job);
    if (admission === "queued") {
      if (job.telemetry) {
        this.activity.note(job.agentId, job.telemetry);
      }
      await this.scheduleNextAlarm();
    }
    return { admission, online: this.connected() };
  }

  getJob(id: string, agentId: string, includeReply = true): JobView | null {
    return this.jobs.view(id, agentId, includeReply);
  }

  async cancelJob(
    id: string,
    agentId: string
  ): Promise<{ job: JobView; cancelled: boolean } | null> {
    const job = this.jobs.view(id, agentId);
    if (!job) {
      return null;
    }
    const cancelled =
      job.status === "queued" && this.jobs.move(id, "queued", "cancelled");
    if (!cancelled) {
      return { job, cancelled };
    }
    await this.scheduleNextAlarm();
    return { job: this.jobs.view(id, agentId) ?? job, cancelled };
  }

  /** Waits for the job to finish, at most one chunk; the Worker repeats. */
  async waitJob(
    id: string,
    agentId: string,
    waitMs: number
  ): Promise<JobView | null> {
    return await this.jobs.waitFinal(
      id,
      agentId,
      Math.min(waitMs, waitChunkMs)
    );
  }

  listJobs(agentId: string): JobSummary[] {
    return this.jobs.listForAgent(agentId);
  }

  /** The connection a job runs under, for card presentation only. */
  jobConnection(id: string): string | null {
    return this.jobs.grantOf(id);
  }

  /**
   * Sets the one alarm to the earliest job deadline. While a drain runs, a
   * recovery alarm stays close in case the broker restarts mid-delivery.
   */
  private async scheduleNextAlarm(): Promise<void> {
    const now = Date.now();
    const drainAt =
      this.readiness() === "ready" && !this.draining
        ? Math.max(now + nextJobMs, this.drainAfter)
        : null;
    const due = earliest(
      this.jobs.nextDue(drainAt, this.pruneAfter),
      clampMin(this.transfers.nextDeadline(), this.pruneAfter),
      this.transferRetryAt,
      this.outbox.nextDue()
    );
    const next = this.draining
      ? Math.min(due ?? Infinity, now + recoveryAlarmMs)
      : due;
    const current = await this.ctx.storage.getAlarm();
    if (next === null) {
      if (current !== null) {
        await this.ctx.storage.deleteAlarm();
      }
      return;
    }
    // Keep an earlier future alarm; replace null, later or already-past alarms.
    if (current === null || current > next || current <= now) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  /** One alarm serves every job and transfer deadline, both queues and retention. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    await alarmStep("settle_overdue", () => this.jobs.settleAllOverdue(now));
    await alarmStep(
      "check_terminals",
      async () => await checkTerminalJobs(this.env, this.jobs, now)
    );
    if (now >= this.pruneAfter) {
      const pruned = await alarmStep(
        "prune",
        async () => await pruneJobs(this.env, this.jobs, now)
      );
      const expired = await alarmStep(
        "expire_transfers",
        async () => await expireTransfers(this.env, this.transfers, now)
      );
      this.pruneAfter = pruned && expired ? 0 : Date.now() + pruneRetryMs;
    }
    if (
      this.readiness() === "ready" &&
      !this.draining &&
      this.jobs.hasQueued()
    ) {
      this.draining = true;
      this.ctx.waitUntil(this.drainQueue());
    }
    if (this.transferRetryAt !== null && this.transferRetryAt <= now) {
      this.transferRetryAt = null;
    }
    if (this.transfers.hasQueued()) {
      this.ctx.waitUntil(this.startTransfers());
    }
    await alarmStep("flush_outbox", async () => await this.flushOutbox());
    await this.scheduleNextAlarm();
  }

  /** Delivers queued jobs in submission order, outside the alarm handler. */
  private async drainQueue(): Promise<void> {
    try {
      const delivered = await drainJobs(this.env, this.jobs, async (call) => {
        const work = this.executeOperation(call, { job: true });
        const entry = this.pending.get(call.id);
        const encoded = await work;
        return entry?.settled ? null : encoded;
      });
      this.drainAfter = delivered ? 0 : Date.now() + undeliveredRetryMs;
    } catch (error) {
      console.error("job_drain_failed", error);
      this.drainAfter = Date.now() + undeliveredRetryMs;
    } finally {
      this.draining = false;
    }
    await this.scheduleNextAlarm();
  }

  revokeSessions(authority?: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(
          JSON.stringify({
            type: "sessions.revoke",
            authority,
            before: Date.now(),
          })
        );
      } catch {
        socket.close(1011, "policy_changed");
      }
    }
  }

  revokeDevice(): void {
    this.revokeSessions();
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(4003, "device_revoked");
    }
  }

  async notifyExtensions(deviceId: string, hasRequests = true): Promise<void> {
    this.sendExtensionRequests(
      hasRequests ? await extensionsForDevice(this.env, deviceId) : []
    );
  }

  private sendExtensionRequests(extensions: ExtensionConnection[]): void {
    this.sendControl({
      type: "connections.extensions",
      connections: extensions.filter((c) => c.requestedAt !== null),
    });
  }

  async connectionExtended(deviceId: string, authority: string): Promise<void> {
    const db = database(this.env);
    const lasting = db
      .select({ id: connections.id })
      .from(connections)
      .innerJoin(devices, eq(devices.id, connections.device_id))
      .where(
        and(
          eq(connections.id, authority),
          eq(connections.device_id, deviceId),
          eq(connections.status, "active"),
          isNull(connections.access_expires_at),
          isNull(devices.removed_at)
        )
      );
    const [active, extensions] = await db.batch([
      lasting,
      extensionsQuery(this.env, deviceId),
    ]);
    if (active.length) {
      this.sendControl({ type: "sessions.extend", authority, expiresAt: null });
    }
    this.sendExtensionRequests(extensionRows(extensions));
  }

  private sendControl(message: unknown): void {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(JSON.stringify(message));
      } catch {
        socket.close(1011, "control_delivery_failed");
      }
    }
  }

  connected(): boolean {
    return this.ctx.getWebSockets().length > 0;
  }

  /** Whether a helper socket is open, and when the newest one connected if it says. */
  presence(): { online: boolean; connectedAt: number | null } {
    let online = false;
    let connectedAt: number | null = null;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as {
        connectedAt?: number;
        disconnected?: boolean;
      } | null;
      if (attachment?.disconnected) {
        continue;
      }
      online = true;
      const at = attachment?.connectedAt;
      if (at !== undefined && (connectedAt === null || at > connectedAt)) {
        connectedAt = at;
      }
    }
    return { online, connectedAt };
  }

  private latestConnection() {
    let latest: { socket: WebSocket; compatible: boolean } | undefined;
    let connectedAt = -1;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as {
        connectedAt?: number;
        protocol?: number;
      } | null;
      const time = attachment?.connectedAt ?? 0;
      if (time >= connectedAt) {
        latest = {
          socket,
          compatible: (attachment?.protocol ?? 0) >= helperProtocolVersion,
        };
        connectedAt = time;
      }
    }
    return latest;
  }

  readiness(): "offline" | "update_required" | "ready" {
    const connection = this.latestConnection();
    if (!connection) {
      return "offline";
    }
    return connection.compatible ? "ready" : "update_required";
  }

  private requestUpdate(): void {
    this.sendControl({
      type: "helper.update_required",
    } satisfies HelperUpdateRequired);
  }

  async executeOperation(
    invocation: Invocation,
    { job = false }: { job?: boolean } = {}
  ): Promise<string> {
    const connection = this.latestConnection();
    if (connection && !connection.compatible) {
      this.requestUpdate();
      return JSON.stringify({
        id: invocation.id,
        ok: false,
        error: "helper_upgrade_required",
        next: helperUpgradeNext,
      });
    }
    if (this.pending.size >= 32) {
      return JSON.stringify({
        id: invocation.id,
        ok: false,
        error: "device_busy",
      });
    }
    const socket = connection?.socket;
    if (!socket) {
      return JSON.stringify({
        id: invocation.id,
        ok: false,
        error: "device_offline",
      });
    }
    // One reply per ID: a second in-flight call would steal the first's reply.
    if (this.pending.has(invocation.id)) {
      return JSON.stringify({
        id: invocation.id,
        ok: false,
        error: "duplicate_request_id",
      });
    }
    return await new Promise<string>((resolve) => {
      const timeout = setTimeout(() => {
        this.pending.delete(invocation.id);
        resolve(
          JSON.stringify({
            id: invocation.id,
            ok: false,
            error: "outcome_unknown",
          })
        );
      }, replyTimeoutMs);
      this.pending.set(invocation.id, {
        socket,
        journaled: isJournaledCall(invocation.operation, invocation.args),
        resolve: (reply) => {
          resolve(JSON.stringify(reply));
        },
        timeout,
        job,
      });
      try {
        socket.send(JSON.stringify(invocation));
      } catch {
        clearTimeout(timeout);
        this.pending.delete(invocation.id);
        resolve(
          JSON.stringify({
            id: invocation.id,
            ok: false,
            error: "outcome_unknown",
          })
        );
      }
    });
  }

  override async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    const reply = parseReplyFrame(message);
    if (!reply) {
      return;
    }
    try {
      if (reply.progress) {
        this.receiveProgress(reply.id, reply.progress);
        return;
      }
      const pending = this.pending.get(reply.id);
      if (!pending) {
        // A late final reply for a job dispatched on an earlier socket.
        const call = this.getCall(reply.id);
        if (call?.kind === "job" && call.operation === "shell.exec") {
          await this.acknowledgeReply(socket, reply);
        }
        return;
      }
      if (pending.job || pending.journaled) {
        pending.settled = await this.acknowledgeReply(
          socket,
          reply,
          pending.job === true
        );
      }
      clearTimeout(pending.timeout);
      this.pending.delete(reply.id);
      pending.resolve(reply);
    } catch (error) {
      console.error("helper_reply_failed", reply.id, error);
    }
  }

  /** `job` false skips the job store: the reply belongs to a direct call. */
  private async acknowledgeReply(
    socket: WebSocket,
    reply: Reply,
    job = true
  ): Promise<boolean> {
    if (queuedCallUndelivered(reply)) {
      return false;
    }
    if (job) {
      await this.persistJobReply(reply);
    }
    socket.send(JSON.stringify({ type: "result.delivered", id: reply.id }));
    return job;
  }

  private async persistJobReply(reply: Reply): Promise<void> {
    if (await settleJob(this.env, this.jobs, reply.id, reply)) {
      await this.scheduleNextAlarm();
    }
  }

  private receiveProgress(id: string, progress: OperationProgress): void {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    pending.progress = progress;
    clearTimeout(pending.timeout);
    pending.timeout = setTimeout(() => {
      this.pending.delete(id);
      pending.resolve({ id, ok: false, error: "outcome_unknown" });
    }, replyTimeoutMs);
    // A heartbeat also keeps a running job from going stale.
    if (pending.job) {
      this.jobs.recordProgress(id, progress);
    }
    if (progress.status === "waiting_on_person") {
      pending.onWaitingOnPerson?.();
    }
  }

  private failPending(socket: WebSocket): void {
    for (const [id, pending] of this.pending) {
      if (pending.socket !== socket) {
        continue;
      }
      clearTimeout(pending.timeout);
      this.pending.delete(id);
      pending.resolve({ id, ok: false, error: "outcome_unknown" });
    }
  }

  override webSocketClose(
    socket: WebSocket,
    code: number,
    _reason: string,
    wasClean: boolean
  ): void {
    this.disconnectHelper(socket, code, wasClean);
  }
  override webSocketError(socket: WebSocket): void {
    this.disconnectHelper(socket, 1006, false);
  }

  private disconnectHelper(
    socket: WebSocket,
    code: number,
    wasClean: boolean
  ): void {
    this.failPending(socket);
    const attachment = socket.deserializeAttachment() as {
      connectedAt?: number;
      disconnected?: boolean;
    } | null;
    if (attachment?.disconnected) {
      return;
    }
    socket.serializeAttachment({ ...attachment, disconnected: true });
    console.info({
      event: "helper_disconnected",
      code,
      wasClean,
      connectedDurationMs:
        attachment?.connectedAt === undefined
          ? null
          : Date.now() - attachment.connectedAt,
    });
    if (
      socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CLOSING
    ) {
      socket.close(closeReplyCode(code));
    }
  }
}

/**
 * Echo the helper's close code when it may go on the wire. Reserved codes
 * (1004-1006, 1015) and unassigned ones make `close()` throw.
 */
function closeReplyCode(code: number): number {
  const sendable =
    (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999);
  return sendable ? code : 1000;
}

function replyStatus(reply: Reply): string {
  return reply.ok ? "completed" : (reply.error ?? "failed");
}

function parseReplyFrame(message: string | ArrayBuffer): Reply | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      typeof message === "string" ? message : new TextDecoder().decode(message)
    );
  } catch {
    // An invalid device frame cannot complete an operation.
    console.warn("helper_reply_invalid", "json");
    return null;
  }
  const reply = operationReplySchema.safeParse(parsed);
  if (!reply.success) {
    console.warn(
      "helper_reply_invalid",
      reply.error.issues.map((issue) => issue.path.join(".")).join(",")
    );
    return null;
  }
  return reply.data;
}

/** The work's reply, or null after `milliseconds` or once `early` settles. */
async function answerWithin(
  work: Promise<string>,
  milliseconds: number,
  early: Promise<void>
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), milliseconds);
  });
  try {
    return await Promise.race([work, late, early.then(() => null)]);
  } finally {
    clearTimeout(timer);
  }
}

function toCallRow(row: {
  id: string;
  agent_id: string;
  operation: string;
  kind: "direct" | "job";
  status: string | null;
  started_at: Date;
  finished_at: number | Date | null;
}): CallRow {
  return {
    ...row,
    started_at: row.started_at.getTime(),
    finished_at:
      row.finished_at instanceof Date
        ? row.finished_at.getTime()
        : row.finished_at,
  };
}

function earliest(...times: (number | null)[]): number | null {
  const set = times.filter((time): time is number => time !== null);
  return set.length ? Math.min(...set) : null;
}

function clampMin(value: number | null, floor: number): number | null {
  return value === null ? null : Math.max(value, floor);
}

/** Each alarm step fails alone, so one broken step can't stop the others. */
async function alarmStep(name: string, step: () => unknown): Promise<boolean> {
  try {
    await step();
    return true;
  } catch (error) {
    console.error("job_alarm_step_failed", name, error);
    return false;
  }
}
