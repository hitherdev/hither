import { and, asc, eq, lte, sql } from "drizzle-orm";

import type { callDatabase } from "../db/call-client";
import { eventOutbox } from "../db/call-schema";
import type { PendingEvent } from "./catalog";

type CallDatabase = ReturnType<typeof callDatabase>;
export type OutboxRow = typeof eventOutbox.$inferSelect;

const outboxRetentionMs = 24 * 60 * 60_000;
const baseRetryMs = 5000;
const maxRetryMs = 5 * 60_000;

/**
 * Broker-side transactional outbox guaranteeing zero lost wakeups between
 * DeviceConnection commits and AgentEvents.emit RPC acknowledgement.
 */
export class EventOutbox {
  private readonly db: CallDatabase;
  private readonly onEnqueued?: () => void;

  constructor(db: CallDatabase, onEnqueued?: () => void) {
    this.db = db;
    this.onEnqueued = onEnqueued;
  }

  /** Must be called inside the same SQLite transaction as the state transition. */
  enqueue(agentId: string, event: PendingEvent, now = Date.now()): void {
    this.db
      .insert(eventOutbox)
      .values({
        event_key: event.eventKey,
        agent_id: agentId,
        payload_json: JSON.stringify(event),
        created_at: new Date(now),
        attempts: 0,
        next_attempt_at: new Date(now),
      })
      .onConflictDoNothing()
      .run();
  }

  /** Called right after commit to trigger an immediate flush attempt. */
  notify(): void {
    this.onEnqueued?.();
  }

  prune(now = Date.now()): void {
    this.db
      .delete(eventOutbox)
      .where(lte(eventOutbox.created_at, new Date(now - outboxRetentionMs)))
      .run();
  }

  due(now = Date.now(), limit = 50): OutboxRow[] {
    return this.db
      .select()
      .from(eventOutbox)
      .where(lte(eventOutbox.next_attempt_at, new Date(now)))
      .orderBy(asc(eventOutbox.created_at))
      .limit(limit)
      .all();
  }

  ack(eventKey: string): void {
    this.db
      .delete(eventOutbox)
      .where(eq(eventOutbox.event_key, eventKey))
      .run();
  }

  retry(eventKey: string, attempts: number, now = Date.now()): void {
    const nextAttempts = attempts + 1;
    const delay = Math.min(
      maxRetryMs,
      baseRetryMs * 2 ** Math.min(attempts, 6)
    );
    this.db
      .update(eventOutbox)
      .set({
        attempts: nextAttempts,
        next_attempt_at: new Date(now + delay),
      })
      .where(
        and(
          eq(eventOutbox.event_key, eventKey),
          eq(eventOutbox.attempts, attempts)
        )
      )
      .run();
  }

  nextDue(): number | null {
    const next = this.db
      .select({ at: sql<number | null>`min(${eventOutbox.next_attempt_at})` })
      .from(eventOutbox)
      .get();
    return next?.at ?? null;
  }

  clear(): void {
    this.db.delete(eventOutbox).run();
  }
}
