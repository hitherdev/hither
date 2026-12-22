import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import { parseCallId } from "../../shared/handle";
import type { callDatabase } from "../db/call-client";
import { transferLinks, transferParts, transfers } from "../db/call-schema";
import { sanitizeErrorCode } from "../events/catalog";
import type { EventOutbox } from "../events/outbox";

type CallDatabase = ReturnType<typeof callDatabase>;
export type Transfer = typeof transfers.$inferSelect;
export type TransferStatus = Transfer["status"];
export type TransferPart = typeof transferParts.$inferSelect;
/** What the Worker sees of a transfer. */
export type TransferRead = "row" | "queue" | "progress";
export type TransferView = Transfer & {
  uploadedBytes?: number;
  /** 1-based place among the computer's queued transfers, while queued. */
  queuePosition?: number;
  /** Set by the broker while queued. */
  waitingFor?: "computer_offline" | "transfer_slot";
};

/**
 * Allowed transfer moves. Exports run queued → pending → initializing →
 * uploading → completing → ready; uploads run uploading → completing → queued →
 * delivering → completed. Any unfinished transfer can cancel, fail, or expire.
 */
export const transferMoves = {
  queued: ["pending", "delivering"],
  pending: ["initializing", "queued"],
  initializing: ["uploading"],
  uploading: ["completing"],
  completing: ["ready", "queued"],
  delivering: ["queued", "completed"],
} as const;
export type MovableStatus = keyof typeof transferMoves;
export type TransferEnd = "cancelled" | "failed" | "expired";
const finalStatuses: TransferStatus[] = [
  "completed",
  "cancelled",
  "failed",
  "expired",
];
/** An export in these statuses isn't downloadable yet. */
const preparingStatuses = new Set<TransferStatus>([
  "queued",
  "pending",
  "initializing",
  "uploading",
  "completing",
]);
const exportOnComputer = new Set<TransferStatus>([
  "pending",
  "initializing",
  "uploading",
  "completing",
]);

/** Transfers the helper works on at once, per computer. */
const maxOnComputer = 4;
/** Unfinished transfers per computer; each holds or will hold R2 staging. */
const maxStagedTransfers = 16;

const minute = 60_000;
const hour = 60 * minute;
const stagedLifetimeMs = hour;
const queuedLifetimeMs = 12 * hour;
const stallMs = 10 * minute;
const finishedRetentionMs = hour;

export const transferTimings = {
  stagedLifetimeMs,
  queuedLifetimeMs,
  stallMs,
  finishedRetentionMs,
} as const;

export function isFinal(status: TransferStatus): boolean {
  return finalStatuses.includes(status);
}

/** True while the helper is staging the export or receiving the upload. */
export function onComputer(
  transfer: Pick<Transfer, "direction" | "status">
): boolean {
  return transfer.direction === "export"
    ? exportOnComputer.has(transfer.status)
    : transfer.status === "delivering";
}
const onComputerSql = or(
  and(
    eq(transfers.direction, "export"),
    sql`${transfers.status} IN ('pending','initializing','uploading','completing')`
  ),
  and(eq(transfers.direction, "upload"), eq(transfers.status, "delivering"))
);
const unfinished = notInArray(transfers.status, finalStatuses);

/** The deadline a transfer gets on entering its status. */
function transferDeadline(
  transfer: Pick<Transfer, "direction" | "status" | "created_at">,
  now: number
): number {
  if (transfer.status === "queued") {
    return transfer.created_at.getTime() + queuedLifetimeMs;
  }
  if (isFinal(transfer.status)) {
    return now + finishedRetentionMs;
  }
  return now + (onComputer(transfer) ? stallMs : stagedLifetimeMs);
}

export interface NewTransfer {
  id: string;
  agentId: string;
  grantId?: string | null;
  direction: Transfer["direction"];
  path: string;
  origin: string;
  /** The upload link's key; an export gets its helper key at dispatch. */
  capabilityHash: string | null;
  policyHash: string;
  /** Known up front for an upload; an export reports it at initialize. */
  size: number | null;
  /** An upload's R2 multipart upload, made before the row. */
  uploadId: string | null;
}

export interface TransferFields {
  size?: number;
  upload_id?: string;
  capability_hash?: string | null;
}

export type StagingCheck = "ok" | "transfer_staging_full";
export type PartCheck = "ok" | "transfer_unavailable";

/**
 * One computer's bulk transfers, in its broker's SQLite. Synchronous: the
 * broker is single-threaded, so each method is atomic.
 */
/** A transfer that just finished for the agent: a downloadable export counts as completed. */
export type SettledTransfer = Pick<
  Transfer,
  "id" | "agent_id" | "direction" | "created_at"
> & { status: "completed" | TransferEnd; error: string | null };

export class TransferStore {
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly db: CallDatabase;
  private readonly onSettled: (transfer: SettledTransfer) => void;
  private readonly outbox?: EventOutbox;

  constructor(
    db: CallDatabase,
    onSettled: (transfer: SettledTransfer) => void = () => {},
    outbox?: EventOutbox
  ) {
    this.db = db;
    this.onSettled = onSettled;
    this.outbox = outbox;
  }

  get(id: string): Transfer | undefined {
    return this.db.select().from(transfers).where(eq(transfers.id, id)).get();
  }

  view(transfer: Transfer | null, read: TransferRead): TransferView | null {
    if (!transfer || read === "row") {
      return transfer;
    }
    const view: TransferView = { ...transfer };
    if (read === "progress") {
      view.uploadedBytes = this.uploadedBytes(transfer.id);
    }
    if (transfer.status === "queued") {
      view.queuePosition = this.queuedBefore(transfer) + 1;
    }
    return view;
  }

  private uploadedBytes(id: string): number {
    const uploaded = this.db
      .select({ bytes: sql<number>`coalesce(sum(${transferParts.bytes}), 0)` })
      .from(transferParts)
      .where(eq(transferParts.transfer_id, id))
      .get();
    return uploaded?.bytes ?? 0;
  }

  private queuedBefore(transfer: Transfer): number {
    const ahead = this.db
      .select({ count: sql<number>`count(*)` })
      .from(transfers)
      .where(
        and(
          eq(transfers.status, "queued"),
          or(
            lt(transfers.created_at, transfer.created_at),
            and(
              eq(transfers.created_at, transfer.created_at),
              lt(transfers.id, transfer.id)
            )
          )
        )
      )
      .get();
    return ahead?.count ?? 0;
  }

  /**
   * Adds an export as queued or an upload as uploading, unless the computer
   * already stages sixteen transfers or the upload's bytes would pass
   * `maxBytes` staged on this computer.
   */
  create(
    transfer: NewTransfer,
    maxBytes: number,
    now = Date.now()
  ): Pick<Transfer, "status" | "expires_at"> | "transfer_staging_full" {
    return this.db.transaction(() => {
      const staged = this.staged();
      if (
        staged.count >= maxStagedTransfers ||
        staged.bytes + (transfer.size ?? 0) > maxBytes
      ) {
        return "transfer_staging_full";
      }
      const status = transfer.direction === "export" ? "queued" : "uploading";
      const createdAt = new Date(now);
      return this.db
        .insert(transfers)
        .values({
          id: transfer.id,
          agent_id: transfer.agentId,
          grant_id: transfer.grantId ?? null,
          direction: transfer.direction,
          status,
          path: transfer.path,
          origin: transfer.origin,
          capability_hash: transfer.capabilityHash,
          size: transfer.size,
          upload_id: transfer.uploadId,
          policy_hash: transfer.policyHash,
          expires_at: new Date(
            transferDeadline(
              { direction: transfer.direction, status, created_at: createdAt },
              now
            )
          ),
          created_at: createdAt,
        })
        .returning({
          status: transfers.status,
          expires_at: transfers.expires_at,
        })
        .get();
    });
  }

  /** Unfinished transfers on this computer and the bytes they stage. */
  private staged(exceptId?: string): { count: number; bytes: number } {
    const row = this.db
      .select({
        count: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(${transfers.size}), 0)`,
      })
      .from(transfers)
      .where(
        and(
          unfinished,
          exceptId === undefined
            ? undefined
            : sql`${transfers.id} <> ${exceptId}`
        )
      )
      .get();
    return { count: row?.count ?? 0, bytes: row?.bytes ?? 0 };
  }

  /** Moves a transfer only from `from`; false when another request moved it first. */
  move<From extends MovableStatus>(
    id: string,
    from: From,
    to: (typeof transferMoves)[From][number],
    fields: TransferFields = {},
    now = Date.now()
  ): boolean {
    const settled = to === "ready" || to === "completed";
    const moved = this.db.transaction(() =>
      this.moveInTransaction(id, from, to, fields, now)
    );
    if (!moved) {
      return false;
    }
    // Waiters care only about leaving preparation, so earlier moves don't wake them.
    if (!preparingStatuses.has(to)) {
      this.wake(id);
    }
    if (settled) {
      this.onSettled({ ...moved, status: "completed", error: null });
      this.outbox?.notify();
    }
    return true;
  }

  private moveInTransaction<From extends MovableStatus>(
    id: string,
    from: From,
    to: (typeof transferMoves)[From][number],
    fields: TransferFields,
    now: number
  ): Transfer | undefined {
    const current = this.get(id);
    if (current?.status !== from) {
      return undefined;
    }
    const expiresAt = transferDeadline({ ...current, status: to }, now);
    this.db
      .update(transfers)
      .set({ ...fields, status: to, expires_at: new Date(expiresAt) })
      .where(and(eq(transfers.id, id), eq(transfers.status, from)))
      .run();
    if (to === "ready" || to === "completed") {
      this.enqueueSettled(current, to, null, now);
    }
    return current;
  }

  /** Must run inside the transaction that settles the transfer. */
  private enqueueSettled(
    transfer: Pick<Transfer, "id" | "agent_id" | "grant_id" | "direction">,
    status: "ready" | "completed" | TransferEnd,
    error: string | null,
    now: number
  ): boolean {
    // Transfers from before events carry no connection, so revocation can't be checked.
    if (!this.outbox || transfer.grant_id === null) {
      return false;
    }
    const deviceId = parseCallId(transfer.id)?.deviceId ?? null;
    this.outbox.enqueue(
      transfer.agent_id,
      {
        eventKey: `transfer.settled:${transfer.id}:${status}`,
        type: "transfer.settled",
        connectionId: transfer.grant_id,
        deviceId,
        occurredAt: now,
        data: {
          deviceId,
          transferHandle: transfer.id,
          direction: transfer.direction,
          status,
          errorCode: sanitizeErrorCode(error),
        },
      },
      now
    );
    return true;
  }

  /** Records an export's size as it starts, unless its bytes would overfill staging. */
  initialize(
    id: string,
    size: number,
    maxBytes: number
  ): StagingCheck | "transfer_already_initialized" {
    return this.db.transaction(() => {
      if (this.get(id)?.status !== "pending") {
        return "transfer_already_initialized";
      }
      if (this.staged(id).bytes + size > maxBytes) {
        return "transfer_staging_full";
      }
      this.moveInTransaction(
        id,
        "pending",
        "initializing",
        { size },
        Date.now()
      );
      return "ok";
    });
  }

  /**
   * Claims the oldest queued transfer for the helper while fewer than four
   * are on the computer: an export becomes pending, an upload delivering.
   * `capabilityHash` is the key of the endpoint it is sent with.
   */
  claimNext(capabilityHash: string, now = Date.now()): Transfer | null {
    return this.db.transaction(() => {
      const busy = this.db
        .select({ count: sql<number>`count(*)` })
        .from(transfers)
        .where(onComputerSql)
        .get();
      if ((busy?.count ?? 0) >= maxOnComputer) {
        return null;
      }
      const next = this.db
        .select()
        .from(transfers)
        .where(
          and(
            eq(transfers.status, "queued"),
            gt(transfers.expires_at, new Date(now))
          )
        )
        .orderBy(asc(transfers.created_at), asc(transfers.id))
        .limit(1)
        .get();
      if (!next) {
        return null;
      }
      const to = next.direction === "export" ? "pending" : "delivering";
      this.moveInTransaction(
        next.id,
        "queued",
        to,
        { capability_hash: capabilityHash },
        now
      );
      return this.get(next.id) ?? null;
    });
  }

  /** Returns work the helper never took, or stopped on, to the queue. Its key stops working. */
  requeue(id: string, from: "pending" | "delivering"): boolean {
    return this.move(id, from, "queued", { capability_hash: null });
  }

  /**
   * Returns a delivery to the queue while it may still wait there, keeping
   * its staged bytes. False when it isn't delivering or its 12 hours from
   * creation have passed.
   */
  retryDelivery(id: string, now = Date.now()): boolean {
    const transfer = this.get(id);
    if (!transfer || transfer.created_at.getTime() + queuedLifetimeMs <= now) {
      return false;
    }
    return this.requeue(id, "delivering");
  }

  hasQueued(): boolean {
    return (
      this.db
        .select({ id: transfers.id })
        .from(transfers)
        .where(eq(transfers.status, "queued"))
        .limit(1)
        .get() !== undefined
    );
  }

  /** A helper heartbeat: work still on the computer gets a fresh stall deadline. */
  touch(id: string, now = Date.now()): Transfer | undefined {
    const transfer = this.get(id);
    if (!transfer || !onComputer(transfer)) {
      return transfer;
    }
    const expiresAt = new Date(now + stallMs);
    this.db
      .update(transfers)
      .set({ expires_at: expiresAt })
      .where(eq(transfers.id, id))
      .run();
    return { ...transfer, expires_at: expiresAt };
  }

  /** Ends an unfinished transfer and revokes its download links. A final status never changes. */
  end(
    id: string,
    status: TransferEnd,
    error: string | null,
    now = Date.now()
  ): boolean {
    const outcome = this.db.transaction(() => {
      const prior = this.get(id);
      const changed = this.db
        .update(transfers)
        .set({
          status,
          error,
          expires_at: new Date(now + finishedRetentionMs),
        })
        .where(and(eq(transfers.id, id), unfinished))
        .returning({ id: transfers.id })
        .get();
      this.db
        .delete(transferLinks)
        .where(eq(transferLinks.transfer_id, id))
        .run();
      if (!changed || !prior) {
        return;
      }
      // A ready export's download window expiring is cleanup, not news.
      const enqueued =
        !(prior.status === "ready" && status === "expired") &&
        this.enqueueSettled(prior, status, error, now);
      return { prior, enqueued };
    });
    if (!outcome) {
      return false;
    }
    this.wake(id);
    // A ready export already settled as completed when it became downloadable.
    if (outcome.prior.status !== "ready") {
      this.onSettled({ ...outcome.prior, status, error });
    }
    if (outcome.enqueued) {
      this.outbox?.notify();
    }
    return true;
  }

  /** Records an uploaded part while the transfer is still uploading; a repeat replaces it. */
  recordPart(part: TransferPart): PartCheck {
    return this.db.transaction(() => {
      if (this.get(part.transfer_id)?.status !== "uploading") {
        return "transfer_unavailable";
      }
      this.db
        .insert(transferParts)
        .values(part)
        .onConflictDoUpdate({
          target: [transferParts.transfer_id, transferParts.part_number],
          set: { etag: part.etag },
        })
        .run();
      return "ok";
    });
  }

  parts(id: string): TransferPart[] {
    return this.db
      .select()
      .from(transferParts)
      .where(eq(transferParts.transfer_id, id))
      .orderBy(asc(transferParts.part_number))
      .all();
  }

  issueLink(id: string, tokenHash: string, expiresAt: number): void {
    this.db
      .insert(transferLinks)
      .values({
        token_hash: tokenHash,
        transfer_id: id,
        expires_at: new Date(expiresAt),
      })
      .run();
  }

  checkLink(id: string, tokenHash: string, now = Date.now()): boolean {
    return (
      this.db
        .select({ id: transferLinks.transfer_id })
        .from(transferLinks)
        .where(
          and(
            eq(transferLinks.token_hash, tokenHash),
            eq(transferLinks.transfer_id, id),
            gt(transferLinks.expires_at, new Date(now))
          )
        )
        .get() !== undefined
    );
  }

  /** Waits until the agent's export is no longer queued or preparing, or `waitMs` passes. */
  async waitReady(
    id: string,
    agentId: string,
    waitMs: number
  ): Promise<TransferView | null> {
    const first = this.owned(id, agentId);
    if (!first || !preparingStatuses.has(first.status) || waitMs <= 0) {
      return this.view(first, "progress");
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
    return this.view(this.owned(id, agentId), "progress");
  }

  private owned(id: string, agentId: string): Transfer | null {
    const transfer = this.get(id);
    return transfer?.agent_id === agentId ? transfer : null;
  }

  private wake(id: string): void {
    for (const done of this.waiters.get(id) ?? []) {
      done();
    }
  }

  /** Transfers at or past their deadline, oldest first. */
  expired(now: number, limit = 100): Transfer[] {
    return this.db
      .select()
      .from(transfers)
      .where(lte(transfers.expires_at, new Date(now)))
      .orderBy(asc(transfers.expires_at))
      .limit(limit)
      .all();
  }

  /** Deletes a transfer; its parts and links cascade. */
  remove(id: string): void {
    this.db.delete(transfers).where(eq(transfers.id, id)).run();
  }

  pruneLinks(now: number): void {
    this.db
      .delete(transferLinks)
      .where(lte(transferLinks.expires_at, new Date(now)))
      .run();
  }

  /** When the next transfer reaches its deadline, or null with none. */
  nextDeadline(): number | null {
    const next = this.db
      .select({ at: sql<number | null>`min(${transfers.expires_at})` })
      .from(transfers)
      .get();
    return next?.at ?? null;
  }

  /** Every transfer with an R2 multipart upload, for computer removal. */
  withUploads(): Transfer[] {
    return this.db
      .select()
      .from(transfers)
      .where(isNotNull(transfers.upload_id))
      .all();
  }

  clear(): void {
    this.db.delete(transfers).run();
    for (const id of this.waiters.keys()) {
      this.wake(id);
    }
  }
}
