import { DurableObject } from "cloudflare:workers";
import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";

import { database } from "../db/client";
import { agents } from "../db/schema";
import type { WebhookEntry } from "../db/schema";
import { formatCursor, matchesEventFilter, parseCursor } from "./catalog";
import type {
  EventData,
  EventFilter,
  EventName,
  PendingEvent,
} from "./catalog";
import { sendSignedWebhook, verifyWebhookEndpoint } from "./delivery";
import type { FailureCategory } from "./delivery";
import { blockedForPoll, blockedForWebhook, readGate } from "./gate";
import type { EventGate } from "./gate";
import migrations from "./migrations";
import {
  eventMeta,
  eventSubscriptions,
  eventVerifications,
  storedEvents,
} from "./schema";
import { randomHex, randomId, sha256Hex, subscriptionId } from "./signing";

const eventRetentionMs = 24 * 60 * 60_000;
const maxRetainedEvents = 1000;
const maxSubscriptions = 10;
const defaultTtlMs = 15 * 60_000;
const minTtlMs = 60_000;
const maxTtlMs = 60 * 60_000;

export const eventTimings = {
  retentionMs: eventRetentionMs,
  maxRetainedEvents,
  maxSubscriptions,
  defaultTtlMs,
  maxTtlMs,
} as const;
const prevSecretGraceMs = 5 * 60_000;
const verifiedCacheMs = 60 * 60_000;
const failedCacheMs = 5 * 60_000;
const maxParallelDeliveries = 6;
const maxPostsPerAlarm = 25;
const maxAttemptsPerDelivery = 5;
const maxConsecutiveGiveups = 3;
const baseBackoffMs = 30_000;
const pollIntervalMs = 30_000;
const gateRetryMs = 30_000;

type EventDb = ReturnType<typeof drizzle>;
type SubscriptionRow = typeof eventSubscriptions.$inferSelect;
type EventRow = typeof storedEvents.$inferSelect;

export interface RpcErrorShape {
  code: number;
  message: string;
  data?: EventData;
}

export interface PollRequest {
  name: EventName;
  filter: EventFilter;
  cursor?: string | null;
  maxAgeMs?: number;
  maxEvents?: number;
}

export interface WireEvent {
  eventId: string;
  name: string;
  timestamp: string;
  cursor: string;
  data: EventData;
}

export interface PollResponse {
  error?: RpcErrorShape;
  result?: {
    events: WireEvent[];
    cursor: string;
    truncated: boolean;
    hasMore: boolean;
    nextPollMs: number;
  };
}

export interface SubscribeRequest {
  agentId: string;
  name: EventName;
  filter: EventFilter;
  canonicalArgsJson: string;
  url: string;
  urlHost: string;
  secret: string;
  origin: string;
  authCheckedAt: number;
  cursor?: string | null;
  maxAgeMs?: number;
  ttlMs?: number | null;
}

export interface SubscribeResponse {
  error?: RpcErrorShape;
  result?: {
    id: string;
    refreshBefore: string;
    cursor: string;
    truncated: boolean;
    deliveryStatus?: {
      active: true;
      lastDeliveryAt: string | null;
      lastError: string | null;
    };
  };
}

export interface UnsubscribeRequest {
  agentId: string;
  name: EventName;
  canonicalArgsJson: string;
  url: string;
}

interface PreparedDelivery {
  sub: SubscriptionRow;
  kind: "event" | "gap";
  seq: number;
  messageId: string;
  body: string;
  secrets: string[];
}

/** D1's answer, valid for events up to `throughSeq`. */
interface DeliveryGate extends EventGate {
  throughSeq: number;
}

interface DeliveryPlan extends PreparedDelivery {
  epoch: string;
  needsGapMessageId: boolean;
}

/** A subscribe waiting on endpoint verification; unsubscribe cancels it. */
interface Reservation {
  cancelled: "removed" | "revoked" | null;
}

type VerificationOutcome =
  | { ok: true }
  | { ok: false; category: FailureCategory };

/** Subscription filters are stored canonical, so they need no second validation. */
function storedFilter(argsJson: string): EventFilter {
  const parsed = JSON.parse(argsJson) as EventFilter;
  return parsed.deviceIds ? { deviceIds: parsed.deviceIds } : {};
}

/**
 * Events of one type after `afterSeq`, through the `events_type_seq` index.
 * Machine IDs bind as one JSON array: SQLite on Cloudflare allows only 100
 * bound parameters, and a filter may name 100 machines.
 */
function eventsOfType(
  name: string,
  filter: EventFilter,
  afterSeq: number,
  throughSeq?: number,
  visibleAfter?: number
) {
  return and(
    eq(storedEvents.type, name),
    gt(storedEvents.seq, afterSeq),
    throughSeq === undefined ? undefined : lte(storedEvents.seq, throughSeq),
    visibleAfter === undefined
      ? undefined
      : gt(storedEvents.occurred_at, visibleAfter),
    filter.deviceIds
      ? sql`${storedEvents.device_id} IN (SELECT value FROM json_each(${JSON.stringify(filter.deviceIds)}))`
      : undefined
  );
}

/** Events at or before this time are past retention, pruned or not. */
function retentionCutoff(now: number): number {
  return now - eventRetentionMs;
}

function grantedTtlMs(ttlMs: number | null | undefined): number {
  if (ttlMs === null) {
    return maxTtlMs;
  }
  if (ttlMs === undefined) {
    return defaultTtlMs;
  }
  return Math.min(maxTtlMs, Math.max(minTtlMs, ttlMs));
}

function refreshBeforeIso(now: number, ttlMs: number): string {
  const margin = Math.min(60_000, Math.floor(ttlMs * 0.2));
  return new Date(now + ttlMs - margin).toISOString();
}

function cursorClearsGap(
  presentedRaw: string | null | undefined,
  gapRaw: string | null,
  epoch: string
): boolean {
  if (!presentedRaw || !gapRaw) {
    return false;
  }
  const presented = parseCursor(presentedRaw);
  const gap = parseCursor(gapRaw);
  return Boolean(
    presented &&
    gap &&
    presented.epoch === epoch &&
    gap.epoch === epoch &&
    presented.seq >= gap.seq
  );
}

function formatEventBody(
  messageId: string,
  event: EventRow,
  epoch: string
): string {
  // Hybrid compat: webhook-id matches body.eventId (per-subscription persisted ID).
  return JSON.stringify({
    eventId: messageId,
    name: event.type,
    timestamp: new Date(event.occurred_at).toISOString(),
    cursor: formatCursor(epoch, event.seq),
    data: JSON.parse(event.data_json) as Record<string, unknown>,
  });
}

function formatGapBody(
  subId: string,
  epoch: string,
  seq: number,
  now: number
): string {
  return JSON.stringify({
    type: "gap",
    subscriptionId: subId,
    cursor: formatCursor(epoch, seq),
    timestamp: new Date(now).toISOString(),
  });
}

function offsetRetention(value: number | null | undefined): number | null {
  return value == null ? null : value + eventRetentionMs;
}

/**
 * Per-agent SQLite Durable Object owning event retention, poll cursors,
 * webhook subscriptions, and alarm-only outbound delivery.
 */
function pollPage(
  snapshot: {
    startSeq: number;
    tip: number;
    epoch: string;
    truncated: boolean;
    rows: EventRow[];
  },
  gate: EventGate,
  limit: number
): NonNullable<PollResponse["result"]> {
  const matched: WireEvent[] = [];
  let cursorSeq = snapshot.startSeq;
  let hasMore = false;
  for (const row of snapshot.rows) {
    if (blockedForPoll(row, gate)) {
      if (matched.length < limit) {
        cursorSeq = row.seq;
      }
      continue;
    }
    if (matched.length >= limit) {
      hasMore = true;
      break;
    }
    matched.push({
      eventId: row.event_id,
      name: row.type,
      timestamp: new Date(row.occurred_at).toISOString(),
      cursor: formatCursor(snapshot.epoch, row.seq),
      data: JSON.parse(row.data_json) as EventData,
    });
    cursorSeq = row.seq;
  }
  return {
    events: matched,
    cursor: formatCursor(snapshot.epoch, hasMore ? cursorSeq : snapshot.tip),
    truncated: snapshot.truncated,
    hasMore,
    nextPollMs: pollIntervalMs,
  };
}

export class AgentEvents extends DurableObject<WorkerEnv> {
  private readonly db: EventDb;
  private readonly reservations = new Map<string, Set<Reservation>>();
  private readonly inFlightVerifications = new Map<
    string,
    Promise<VerificationOutcome>
  >();

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.db = drizzle(ctx.storage);
    void ctx.blockConcurrencyWhile(async () => {
      migrate(this.db, migrations);
      this.ensureMeta();
    });
  }

  private ensureMeta() {
    const existing = this.db
      .select()
      .from(eventMeta)
      .where(eq(eventMeta.id, 1))
      .get();
    if (existing) {
      return existing;
    }
    const created = {
      id: 1,
      epoch: randomHex(8),
      next_seq: 0,
      next_generation: 0,
      terminated_at: 0,
      agent_id: null,
      synced_webhooks_json: null,
    };
    this.db.insert(eventMeta).values(created).onConflictDoNothing().run();
    return (
      this.db.select().from(eventMeta).where(eq(eventMeta.id, 1)).get() ??
      created
    );
  }

  private origin(): string {
    return this.env.BETTER_AUTH_URL ?? "https://hither.dev";
  }

  /**
   * Deletes what retention no longer keeps. Appends enforce the count bound;
   * the alarm, due when the oldest event expires, clears an idle stream.
   * Polls skip this and hide expired rows themselves.
   */
  private pruneRetention(now: number): void {
    const cutoff = retentionCutoff(now);
    this.db
      .delete(eventSubscriptions)
      .where(lte(eventSubscriptions.expires_at, now))
      .run();
    this.db
      .delete(eventVerifications)
      .where(lte(eventVerifications.expires_at, now))
      .run();
    this.db
      .delete(storedEvents)
      .where(lte(storedEvents.occurred_at, cutoff))
      .run();
    this.db
      .delete(storedEvents)
      .where(
        sql`${storedEvents.seq} <= (SELECT ${storedEvents.seq} FROM ${storedEvents} ORDER BY ${storedEvents.seq} DESC LIMIT 1 OFFSET ${maxRetainedEvents})`
      )
      .run();
  }

  /** The oldest retained event; with `now`, ignoring any not yet pruned. */
  private oldestKeptSeq(now?: number): number | null {
    const row = this.db
      .select({ seq: sql<number | null>`min(${storedEvents.seq})` })
      .from(storedEvents)
      .where(
        now === undefined
          ? undefined
          : gt(storedEvents.occurred_at, retentionCutoff(now))
      )
      .get();
    return row?.seq ?? null;
  }

  private wakeIdleSubscriptions(event: PendingEvent, now: number): void {
    const idleSubs = this.db
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.name, event.type),
          gt(eventSubscriptions.expires_at, now),
          sql`${eventSubscriptions.next_delivery_at} IS NULL`
        )
      )
      .all();
    for (const sub of idleSubs) {
      if (
        matchesEventFilter(
          { type: event.type, device_id: event.deviceId },
          sub.name,
          storedFilter(sub.args_json)
        )
      ) {
        this.db
          .update(eventSubscriptions)
          .set({ next_delivery_at: now })
          .where(eq(eventSubscriptions.id, sub.id))
          .run();
      }
    }
  }

  /** Appends an occurrence idempotently and wakes matching idle subscriptions. */
  async emit(event: PendingEvent): Promise<void> {
    const now = Date.now();
    const inserted = this.db.transaction(() => {
      const meta = this.ensureMeta();
      const existing = this.db
        .select({ seq: storedEvents.seq })
        .from(storedEvents)
        .where(eq(storedEvents.event_key, event.eventKey))
        .get();
      if (existing) {
        return false;
      }
      const seq = meta.next_seq + 1;
      this.db
        .update(eventMeta)
        .set({ next_seq: seq })
        .where(eq(eventMeta.id, 1))
        .run();
      this.db
        .insert(storedEvents)
        .values({
          seq,
          event_key: event.eventKey,
          event_id: randomId("evt_", 16),
          connection_id: event.connectionId,
          device_id: event.deviceId,
          type: event.type,
          occurred_at: event.occurredAt,
          data_json: JSON.stringify(event.data),
        })
        .run();
      this.pruneRetention(now);
      this.wakeIdleSubscriptions(event, now);
      return true;
    });
    if (inserted) {
      await this.scheduleNextAlarm();
    }
  }

  private resolveNullCursor(
    maxAgeMs: number | undefined,
    now: number,
    epoch: string,
    tip: number
  ) {
    if (maxAgeMs === undefined) {
      return { ok: true as const, startSeq: tip, truncated: false, epoch, tip };
    }
    const since = now - maxAgeMs;
    const first = this.db
      .select({ seq: storedEvents.seq })
      .from(storedEvents)
      .where(
        and(
          sql`${storedEvents.occurred_at} >= ${since}`,
          gt(storedEvents.occurred_at, retentionCutoff(now))
        )
      )
      .orderBy(asc(storedEvents.seq))
      .limit(1)
      .get();
    return {
      ok: true as const,
      startSeq: first ? first.seq - 1 : tip,
      truncated: false,
      epoch,
      tip,
    };
  }

  private resolveParsedCursor(
    parsed: { epoch: string; seq: number },
    epoch: string,
    tip: number,
    now: number
  ) {
    const oldest = this.oldestKeptSeq(now);
    const earliestBefore = oldest === null ? tip : oldest - 1;
    if (parsed.epoch !== epoch) {
      return {
        ok: true as const,
        startSeq: earliestBefore,
        truncated: true,
        epoch,
        tip,
      };
    }
    if (oldest === null || parsed.seq < oldest - 1) {
      const truncated = oldest === null ? parsed.seq < tip : true;
      return {
        ok: true as const,
        startSeq: earliestBefore,
        truncated,
        epoch,
        tip,
      };
    }
    return {
      ok: true as const,
      startSeq: parsed.seq,
      truncated: false,
      epoch,
      tip,
    };
  }

  private resolveStartCursor(
    cursor: string | null | undefined,
    maxAgeMs: number | undefined,
    now: number
  ):
    | {
        ok: true;
        startSeq: number;
        truncated: boolean;
        epoch: string;
        tip: number;
      }
    | { ok: false; error: RpcErrorShape } {
    const meta = this.ensureMeta();
    if (cursor == null) {
      return this.resolveNullCursor(maxAgeMs, now, meta.epoch, meta.next_seq);
    }
    const parsed = parseCursor(cursor);
    if (!parsed) {
      return { ok: false, error: { code: -32_602, message: "Invalid cursor" } };
    }
    if (parsed.epoch === meta.epoch && parsed.seq > meta.next_seq) {
      return {
        ok: false,
        error: { code: -32_602, message: "Cursor ahead of stream" },
      };
    }
    return this.resolveParsedCursor(parsed, meta.epoch, meta.next_seq, now);
  }

  /**
   * Serves `events/poll` with stable event IDs and cursor progression. Job and
   * transfer events show only while D1 says their connection is active.
   */
  async poll(request: PollRequest): Promise<PollResponse> {
    const now = Date.now();
    const snapshot = this.db.transaction(() => {
      const resolved = this.resolveStartCursor(
        request.cursor,
        request.maxAgeMs,
        now
      );
      if (!resolved.ok) {
        return resolved;
      }
      const rows = this.db
        .select()
        .from(storedEvents)
        .where(
          eventsOfType(
            request.name,
            request.filter,
            resolved.startSeq,
            undefined,
            retentionCutoff(now)
          )
        )
        .orderBy(asc(storedEvents.seq))
        .all();
      return { ...resolved, rows };
    });
    if (!snapshot.ok) {
      return { error: snapshot.error };
    }
    const gate = await readGate(this.env, snapshot.rows, {
      devices: false,
      now,
    });
    return {
      result: pollPage(snapshot, gate, request.maxEvents ?? 50),
    };
  }

  private refreshLiveSubscription(
    existing: SubscriptionRow,
    request: SubscribeRequest,
    now: number,
    ttlMs: number
  ): SubscribeResponse {
    const meta = this.ensureMeta();
    const rotated = request.secret !== existing.secret;
    const clearGap =
      existing.gap_pending === 1 &&
      cursorClearsGap(request.cursor, existing.gap_cursor, meta.epoch);
    const gapPending = clearGap ? 0 : existing.gap_pending;
    const gapCursor = clearGap ? null : existing.gap_cursor;
    this.db
      .update(eventSubscriptions)
      .set({
        expires_at: now + ttlMs,
        ...(rotated
          ? {
              secret: request.secret,
              prev_secret: existing.secret,
              prev_secret_until: now + prevSecretGraceMs,
            }
          : {}),
        gap_pending: gapPending,
        gap_cursor: gapCursor,
      })
      .where(
        and(
          eq(eventSubscriptions.id, existing.id),
          eq(eventSubscriptions.generation, existing.generation)
        )
      )
      .run();
    return {
      result: {
        id: existing.id,
        refreshBefore: refreshBeforeIso(now, ttlMs),
        cursor: formatCursor(meta.epoch, existing.watermark_seq),
        truncated: gapPending === 1,
        deliveryStatus: {
          active: true,
          lastDeliveryAt:
            existing.last_delivery_at === null
              ? null
              : new Date(existing.last_delivery_at).toISOString(),
          lastError: existing.last_error,
        },
      },
    };
  }

  private async ensureVerified(
    subId: string,
    request: SubscribeRequest
  ): Promise<VerificationOutcome> {
    const now = Date.now();
    const cached = this.db
      .select()
      .from(eventVerifications)
      .where(eq(eventVerifications.url, request.url))
      .get();
    if (cached && cached.expires_at > now) {
      return cached.status === "verified"
        ? { ok: true }
        : {
            ok: false,
            category:
              (cached.category as FailureCategory | null) ??
              "verification_failed",
          };
    }
    const existing = this.inFlightVerifications.get(request.url);
    if (existing) {
      return await existing;
    }
    const promise = this.runVerification(subId, request).finally(() => {
      this.inFlightVerifications.delete(request.url);
    });
    this.inFlightVerifications.set(request.url, promise);
    return await promise;
  }

  private async runVerification(
    subId: string,
    request: SubscribeRequest
  ): Promise<VerificationOutcome> {
    const now = Date.now();
    const outcome = await verifyWebhookEndpoint({
      url: request.url,
      host: request.urlHost,
      origin: request.origin,
      allowedHosts: this.env.HITHER_MCP_WEBHOOK_ALLOWED_HOSTS,
      subscriptionId: subId,
      secret: request.secret,
      rateLimit: this.env.WEBHOOK_VERIFY_RATE_LIMIT,
      now,
    });
    if (outcome.ok) {
      this.cacheVerification(
        request.url,
        "verified",
        null,
        now + verifiedCacheMs
      );
      return outcome;
    }
    if (outcome.category !== "rate_limited") {
      this.cacheVerification(
        request.url,
        "failed",
        outcome.category,
        now + failedCacheMs
      );
    }
    return outcome;
  }

  private cacheVerification(
    url: string,
    status: "verified" | "failed",
    category: FailureCategory | null,
    expiresAt: number
  ): void {
    this.db
      .insert(eventVerifications)
      .values({ url, status, category, expires_at: expiresAt })
      .onConflictDoUpdate({
        target: eventVerifications.url,
        set: { status, category, expires_at: expiresAt },
      })
      .run();
  }

  /** Creates or refreshes a webhook subscription with quota reservation and verification. */
  async subscribe(request: SubscribeRequest): Promise<SubscribeResponse> {
    const now = Date.now();
    const ttlMs = grantedTtlMs(request.ttlMs);
    const id = await subscriptionId(
      request.agentId,
      request.url,
      request.name,
      request.canonicalArgsJson
    );
    const precheck = this.reserveSubscriptionSlot(id, request, now, ttlMs);
    if (!("reservation" in precheck)) {
      if (precheck.result) {
        await this.subscriptionsChanged();
      }
      return precheck;
    }
    const { reservation } = precheck;
    try {
      const verified = await this.ensureVerified(id, request);
      if (reservation.cancelled === "revoked") {
        return { error: { code: -32_024, message: "Agent was revoked" } };
      }
      if (reservation.cancelled) {
        return {
          error: {
            code: -32_602,
            message: "Subscription was removed while it was being verified",
          },
        };
      }
      if (!verified.ok) {
        await this.scheduleNextAlarm();
        return {
          error: {
            code: -32_027,
            message: "Webhook endpoint verification failed",
            data: { reason: verified.category },
          },
        };
      }
      const committed = this.commitNewSubscription(
        id,
        request,
        Date.now(),
        ttlMs
      );
      await this.subscriptionsChanged();
      return committed;
    } finally {
      this.release(id, reservation);
    }
  }

  private release(id: string, reservation: Reservation): void {
    const held = this.reservations.get(id);
    held?.delete(reservation);
    if (held?.size === 0) {
      this.reservations.delete(id);
    }
  }

  private cancelReservations(id?: string): void {
    for (const [heldId, held] of this.reservations) {
      if (id === undefined || heldId === id) {
        for (const reservation of held) {
          reservation.cancelled ??= id === undefined ? "revoked" : "removed";
        }
      }
    }
  }

  private reserveSubscriptionSlot(
    id: string,
    request: SubscribeRequest,
    now: number,
    ttlMs: number
  ): SubscribeResponse | { reservation: Reservation } {
    return this.db.transaction(() => {
      this.pruneRetention(now);
      const meta = this.ensureMeta();
      if (request.authCheckedAt < meta.terminated_at) {
        return { error: { code: -32_024, message: "Agent was revoked" } };
      }
      const existing = this.db
        .select()
        .from(eventSubscriptions)
        .where(
          and(
            eq(eventSubscriptions.id, id),
            gt(eventSubscriptions.expires_at, now)
          )
        )
        .get();
      if (existing) {
        if (request.cursor != null && !parseCursor(request.cursor)) {
          return { error: { code: -32_602, message: "Invalid cursor" } };
        }
        return this.refreshLiveSubscription(existing, request, now, ttlMs);
      }
      const cursorCheck = this.resolveStartCursor(
        request.cursor,
        request.maxAgeMs,
        now
      );
      if (!cursorCheck.ok) {
        return { error: cursorCheck.error };
      }
      const activeIds = new Set(
        this.db
          .select({ id: eventSubscriptions.id })
          .from(eventSubscriptions)
          .where(gt(eventSubscriptions.expires_at, now))
          .all()
          .map((row) => row.id)
      );
      const reserved = [...this.reservations.keys()].filter(
        (pendingId) => pendingId !== id && !activeIds.has(pendingId)
      ).length;
      if (activeIds.size + reserved >= maxSubscriptions) {
        return {
          error: {
            code: -32_025,
            message: "Subscription limit reached",
            data: { limit: maxSubscriptions },
          },
        };
      }
      const reservation: Reservation = { cancelled: null };
      const held = this.reservations.get(id) ?? new Set<Reservation>();
      held.add(reservation);
      this.reservations.set(id, held);
      if (meta.agent_id !== request.agentId) {
        this.db
          .update(eventMeta)
          .set({ agent_id: request.agentId })
          .where(eq(eventMeta.id, 1))
          .run();
      }
      return { reservation };
    });
  }

  private commitNewSubscription(
    id: string,
    request: SubscribeRequest,
    now: number,
    ttlMs: number
  ): SubscribeResponse {
    return this.db.transaction(() => {
      this.pruneRetention(now);
      const meta = this.ensureMeta();
      if (request.authCheckedAt < meta.terminated_at) {
        return { error: { code: -32_024, message: "Agent was revoked" } };
      }
      const existing = this.db
        .select()
        .from(eventSubscriptions)
        .where(
          and(
            eq(eventSubscriptions.id, id),
            gt(eventSubscriptions.expires_at, now)
          )
        )
        .get();
      if (existing) {
        return this.refreshLiveSubscription(existing, request, now, ttlMs);
      }
      const activeCount =
        this.db
          .select({ n: sql<number>`count(*)` })
          .from(eventSubscriptions)
          .where(gt(eventSubscriptions.expires_at, now))
          .get()?.n ?? 0;
      if (activeCount >= maxSubscriptions) {
        return {
          error: {
            code: -32_025,
            message: "Subscription limit reached",
            data: { limit: maxSubscriptions },
          },
        };
      }
      const resolved = this.resolveStartCursor(
        request.cursor,
        request.maxAgeMs,
        now
      );
      if (!resolved.ok) {
        return { error: resolved.error };
      }
      const generation = meta.next_generation + 1;
      this.db
        .update(eventMeta)
        .set({ next_generation: generation })
        .where(eq(eventMeta.id, 1))
        .run();
      const hasWork = this.hasEligibleWebhookWork(
        request.name,
        request.filter,
        resolved.startSeq,
        resolved.truncated
      );
      const row = {
        id,
        generation,
        name: request.name,
        args_json: request.canonicalArgsJson,
        url: request.url,
        url_host: request.urlHost,
        secret: request.secret,
        prev_secret: null,
        prev_secret_until: null,
        expires_at: now + ttlMs,
        watermark_seq: resolved.startSeq,
        last_delivery_at: null,
        last_error: null,
        gap_pending: 0,
        gap_cursor: null,
        pending_kind: null,
        pending_seq: null,
        pending_message_id: null,
        attempt: 0,
        consecutive_giveups: 0,
        next_delivery_at: hasWork ? now : null,
      };
      this.db
        .insert(eventSubscriptions)
        .values(row)
        .onConflictDoUpdate({ target: eventSubscriptions.id, set: row })
        .run();
      return {
        result: {
          id,
          refreshBefore: refreshBeforeIso(now, ttlMs),
          cursor: formatCursor(resolved.epoch, resolved.startSeq),
          truncated: resolved.truncated,
        },
      };
    });
  }

  /** Whether anything could be due; delivery checks D1 before sending. */
  private hasEligibleWebhookWork(
    name: string,
    filter: EventFilter,
    watermarkSeq: number,
    gapPending: boolean
  ): boolean {
    if (gapPending) {
      return true;
    }
    const oldest = this.oldestKeptSeq();
    if (oldest !== null && watermarkSeq < oldest - 1) {
      return true;
    }
    const next = this.db
      .select({ seq: storedEvents.seq })
      .from(storedEvents)
      .where(eventsOfType(name, filter, watermarkSeq))
      .limit(1)
      .get();
    return next !== undefined;
  }

  /** Deletes a matching subscription synchronously and returns idempotently. */
  async unsubscribe(request: UnsubscribeRequest): Promise<void> {
    const id = await subscriptionId(
      request.agentId,
      request.url,
      request.name,
      request.canonicalArgsJson
    );
    this.cancelReservations(id);
    this.db
      .delete(eventSubscriptions)
      .where(eq(eventSubscriptions.id, id))
      .run();
    await this.subscriptionsChanged();
  }

  /**
   * Synchronously wipes subscriptions and retained events, stamps terminated_at
   * before any await to block in-flight subscribes, then sends best-effort notices.
   */
  async terminateAll(): Promise<void> {
    const now = Date.now();
    const former = this.db.transaction(() => {
      this.ensureMeta();
      const live = this.db
        .select()
        .from(eventSubscriptions)
        .where(gt(eventSubscriptions.expires_at, now))
        .all();
      this.db.delete(eventSubscriptions).run();
      this.db.delete(storedEvents).run();
      this.db.delete(eventVerifications).run();
      this.db
        .update(eventMeta)
        .set({ terminated_at: now, epoch: randomHex(8) })
        .where(eq(eventMeta.id, 1))
        .run();
      return live;
    });
    this.cancelReservations();
    await this.ctx.storage.deleteAlarm();
    await this.syncWebhooks(now);
    await Promise.allSettled(
      former.map(async (sub) => {
        await this.sendTerminatedNotice(sub, "revoked", now);
      })
    );
  }

  private async sendTerminatedNotice(
    sub: Pick<
      SubscriptionRow,
      | "id"
      | "generation"
      | "url"
      | "secret"
      | "prev_secret"
      | "prev_secret_until"
    >,
    reason: string,
    now: number
  ): Promise<void> {
    const digest = await sha256Hex(`${sub.id}:${sub.generation}`);
    const webhookId = `msg_terminated_${digest.slice(0, 24)}`;
    const secrets =
      sub.prev_secret &&
      sub.prev_secret_until !== null &&
      now < sub.prev_secret_until
        ? [sub.secret, sub.prev_secret]
        : [sub.secret];
    await sendSignedWebhook({
      url: sub.url,
      origin: this.origin(),
      allowedHosts: this.env.HITHER_MCP_WEBHOOK_ALLOWED_HOSTS,
      subscriptionId: sub.id,
      webhookId,
      secrets,
      body: JSON.stringify({
        type: "terminated",
        subscriptionId: sub.id,
        reason,
        timestamp: new Date(now).toISOString(),
      }),
      now,
    });
  }

  private async subscriptionsChanged(): Promise<void> {
    await this.syncWebhooks(Date.now());
    await this.scheduleNextAlarm();
  }

  /**
   * Writes the live webhook hosts to D1 for the dashboard when they changed.
   * Never URLs or secrets. A failed write is retried on the next alarm.
   */
  private async syncWebhooks(now: number): Promise<void> {
    const meta = this.ensureMeta();
    if (!meta.agent_id) {
      return;
    }
    const entries: WebhookEntry[] = this.db
      .select({
        host: eventSubscriptions.url_host,
        expiresAt: eventSubscriptions.expires_at,
      })
      .from(eventSubscriptions)
      .where(gt(eventSubscriptions.expires_at, now))
      .orderBy(asc(eventSubscriptions.url_host), asc(eventSubscriptions.id))
      .all();
    const json = JSON.stringify(entries);
    if (json === (meta.synced_webhooks_json ?? "[]")) {
      return;
    }
    try {
      await database(this.env)
        .update(agents)
        .set({ event_webhooks: entries })
        .where(eq(agents.id, meta.agent_id))
        .run();
    } catch (error) {
      console.error("event_webhooks_sync_failed", error);
      return;
    }
    this.db
      .update(eventMeta)
      .set({ synced_webhooks_json: json })
      .where(eq(eventMeta.id, 1))
      .run();
  }

  /** Alarm-only delivery driver: bounded batch, parallel across subscriptions, hibernates when idle. */
  override async alarm(): Promise<void> {
    const startNow = Date.now();
    this.db.transaction(() => {
      this.ensureMeta();
      this.pruneRetention(startNow);
    });
    let postsSent = 0;
    while (postsSent < maxPostsPerAlarm) {
      const sent = await this.deliverOneRound(maxPostsPerAlarm - postsSent);
      if (sent === 0) {
        break;
      }
      postsSent += sent;
    }
    await this.syncWebhooks(Date.now());
    await this.scheduleNextAlarm();
  }

  private async deliverOneRound(remainingBudget: number): Promise<number> {
    const now = Date.now();
    const due = this.db
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          gt(eventSubscriptions.expires_at, now),
          isNotNull(eventSubscriptions.next_delivery_at),
          lte(eventSubscriptions.next_delivery_at, now)
        )
      )
      .orderBy(
        asc(eventSubscriptions.next_delivery_at),
        asc(eventSubscriptions.id)
      )
      .limit(Math.min(maxParallelDeliveries, remainingBudget))
      .all();
    if (due.length === 0) {
      return 0;
    }
    const gate = await this.readDeliveryGate(due, now);
    if (!gate) {
      return 0;
    }
    const prepared: PreparedDelivery[] = [];
    for (const sub of due) {
      const next = await this.prepareDelivery(sub.id, gate, now);
      if (next) {
        prepared.push(next);
      }
    }
    if (prepared.length === 0) {
      return 0;
    }
    const settled = await Promise.allSettled(
      prepared.map(async (item) => ({
        item,
        result: await sendSignedWebhook({
          url: item.sub.url,
          origin: this.origin(),
          allowedHosts: this.env.HITHER_MCP_WEBHOOK_ALLOWED_HOSTS,
          subscriptionId: item.sub.id,
          webhookId: item.messageId,
          secrets: item.secrets,
          body: item.body,
          now: Date.now(),
        }),
      }))
    );
    const toTerminate: SubscriptionRow[] = [];
    const doneAt = Date.now();
    for (const entry of settled) {
      if (entry.status !== "fulfilled") {
        continue;
      }
      const terminated = this.applyDeliveryOutcome(
        entry.value.item,
        entry.value.result,
        doneAt
      );
      if (terminated) {
        toTerminate.push(terminated);
      }
    }
    if (toTerminate.length > 0) {
      await Promise.allSettled(
        toTerminate.map(async (sub) => {
          await this.sendTerminatedNotice(sub, "delivery_failed", Date.now());
        })
      );
    }
    return prepared.length;
  }

  /**
   * Reads D1 for every event the due subscriptions could send next. When D1
   * can't answer, nothing is sent and the subscriptions retry later.
   */
  private async readDeliveryGate(
    due: SubscriptionRow[],
    now: number
  ): Promise<DeliveryGate | null> {
    const fromSeq = Math.min(...due.map((sub) => sub.watermark_seq));
    const throughSeq = this.ensureMeta().next_seq;
    const rows = this.db
      .select({
        type: storedEvents.type,
        connection_id: storedEvents.connection_id,
        device_id: storedEvents.device_id,
      })
      .from(storedEvents)
      .where(
        and(gt(storedEvents.seq, fromSeq), lte(storedEvents.seq, throughSeq))
      )
      .all();
    try {
      const gate = await readGate(this.env, rows, { devices: true, now });
      return { ...gate, throughSeq };
    } catch (error) {
      console.error("event_gate_read_failed", error);
      this.db
        .update(eventSubscriptions)
        .set({ next_delivery_at: now + gateRetryMs })
        .where(
          inArray(
            eventSubscriptions.id,
            due.map((sub) => sub.id)
          )
        )
        .run();
      return null;
    }
  }

  private async prepareDelivery(
    subId: string,
    gate: DeliveryGate,
    now: number
  ): Promise<PreparedDelivery | null> {
    const plan = this.db.transaction(() =>
      this.selectPendingDelivery(subId, gate, now)
    );
    if (!plan) {
      return null;
    }
    if (!plan.needsGapMessageId) {
      return plan;
    }
    const digest = await sha256Hex(`${plan.sub.id}:${plan.seq}`);
    const messageId = `msg_gap_${digest.slice(0, 24)}`;
    const persisted = this.db
      .update(eventSubscriptions)
      .set({
        pending_kind: "gap",
        pending_seq: plan.seq,
        pending_message_id: messageId,
      })
      .where(
        and(
          eq(eventSubscriptions.id, plan.sub.id),
          eq(eventSubscriptions.generation, plan.sub.generation)
        )
      )
      .returning({ id: eventSubscriptions.id })
      .get();
    if (!persisted) {
      return null;
    }
    return {
      sub: plan.sub,
      kind: "gap",
      seq: plan.seq,
      messageId,
      body: formatGapBody(plan.sub.id, plan.epoch, plan.seq, now),
      secrets: plan.secrets,
    };
  }

  private resolveActiveSecrets(sub: SubscriptionRow, now: number): string[] {
    if (!sub.prev_secret || sub.prev_secret_until === null) {
      return [sub.secret];
    }
    if (now < sub.prev_secret_until) {
      return [sub.secret, sub.prev_secret];
    }
    this.db
      .update(eventSubscriptions)
      .set({ prev_secret: null, prev_secret_until: null })
      .where(
        and(
          eq(eventSubscriptions.id, sub.id),
          eq(eventSubscriptions.generation, sub.generation)
        )
      )
      .run();
    return [sub.secret];
  }

  private clearSuppressedPending(
    sub: SubscriptionRow,
    nextWatermark: number
  ): void {
    this.db
      .update(eventSubscriptions)
      .set({
        watermark_seq: nextWatermark,
        pending_kind: null,
        pending_seq: null,
        pending_message_id: null,
        attempt: 0,
      })
      .where(
        and(
          eq(eventSubscriptions.id, sub.id),
          eq(eventSubscriptions.generation, sub.generation)
        )
      )
      .run();
    sub.watermark_seq = nextWatermark;
  }

  private static resumePendingGap(
    sub: SubscriptionRow,
    epoch: string,
    secrets: string[],
    now: number
  ): DeliveryPlan | null {
    if (sub.pending_kind !== "gap" || sub.pending_seq === null) {
      return null;
    }
    const messageId = sub.pending_message_id ?? "";
    const hasId = Boolean(messageId);
    return {
      sub,
      epoch,
      kind: "gap",
      seq: sub.pending_seq,
      messageId,
      needsGapMessageId: !hasId,
      body: hasId ? formatGapBody(sub.id, epoch, sub.pending_seq, now) : "",
      secrets,
    };
  }

  private resumePendingDelivery(
    sub: SubscriptionRow,
    epoch: string,
    secrets: string[],
    gate: DeliveryGate,
    now: number
  ): DeliveryPlan | null {
    const gapPlan = AgentEvents.resumePendingGap(sub, epoch, secrets, now);
    if (gapPlan) {
      return gapPlan;
    }
    if (
      sub.pending_kind !== "event" ||
      sub.pending_seq === null ||
      !sub.pending_message_id
    ) {
      return null;
    }
    const event = this.db
      .select()
      .from(storedEvents)
      .where(eq(storedEvents.seq, sub.pending_seq))
      .get();
    if (event && !blockedForWebhook(event, gate)) {
      return {
        sub,
        epoch,
        kind: "event",
        seq: event.seq,
        messageId: sub.pending_message_id,
        needsGapMessageId: false,
        body: formatEventBody(sub.pending_message_id, event, epoch),
        secrets,
      };
    }
    this.clearSuppressedPending(sub, event ? event.seq : sub.watermark_seq);
    return null;
  }

  private selectNextEligibleEvent(
    sub: SubscriptionRow,
    epoch: string,
    secrets: string[],
    gate: DeliveryGate
  ): DeliveryPlan | null {
    const candidates = this.db
      .select()
      .from(storedEvents)
      .where(
        eventsOfType(
          sub.name,
          storedFilter(sub.args_json),
          sub.watermark_seq,
          gate.throughSeq
        )
      )
      .orderBy(asc(storedEvents.seq))
      .all();
    let skippedTo = sub.watermark_seq;
    for (const row of candidates) {
      if (blockedForWebhook(row, gate)) {
        skippedTo = row.seq;
        continue;
      }
      const messageId = randomId("evt_", 16);
      this.db
        .update(eventSubscriptions)
        .set({
          watermark_seq: skippedTo,
          pending_kind: "event",
          pending_seq: row.seq,
          pending_message_id: messageId,
          attempt: 0,
        })
        .where(
          and(
            eq(eventSubscriptions.id, sub.id),
            eq(eventSubscriptions.generation, sub.generation)
          )
        )
        .run();
      return {
        sub,
        epoch,
        kind: "event",
        seq: row.seq,
        messageId,
        needsGapMessageId: false,
        body: formatEventBody(messageId, row, epoch),
        secrets,
      };
    }
    // Events after the gate's read wait for the next round.
    const newer = this.hasEligibleWebhookWork(
      sub.name,
      storedFilter(sub.args_json),
      gate.throughSeq,
      false
    );
    this.db
      .update(eventSubscriptions)
      .set({
        watermark_seq: gate.throughSeq,
        pending_kind: null,
        pending_seq: null,
        pending_message_id: null,
        attempt: 0,
        next_delivery_at: newer ? Date.now() : null,
      })
      .where(
        and(
          eq(eventSubscriptions.id, sub.id),
          eq(eventSubscriptions.generation, sub.generation)
        )
      )
      .run();
    return null;
  }

  private selectPendingDelivery(
    subId: string,
    gate: DeliveryGate,
    now: number
  ): DeliveryPlan | null {
    const sub = this.db
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.id, subId),
          gt(eventSubscriptions.expires_at, now)
        )
      )
      .get();
    if (!sub) {
      return null;
    }
    const secrets = this.resolveActiveSecrets(sub, now);
    const meta = this.ensureMeta();
    const resumed = this.resumePendingDelivery(
      sub,
      meta.epoch,
      secrets,
      gate,
      now
    );
    if (resumed) {
      return resumed;
    }
    const oldest = this.oldestKeptSeq();
    if (oldest !== null && sub.watermark_seq < oldest - 1) {
      return {
        sub,
        epoch: meta.epoch,
        kind: "gap",
        seq: oldest - 1,
        messageId: "",
        needsGapMessageId: true,
        body: "",
        secrets,
      };
    }
    return this.selectNextEligibleEvent(sub, meta.epoch, secrets, gate);
  }

  private completeDelivered(
    current: SubscriptionRow,
    item: PreparedDelivery,
    guard: ReturnType<typeof and>,
    now: number,
    errorCategory: FailureCategory | null
  ): void {
    const hasMore = this.hasEligibleWebhookWork(
      current.name,
      storedFilter(current.args_json),
      item.seq,
      false
    );
    const succeeded = errorCategory === null;
    this.db
      .update(eventSubscriptions)
      .set({
        watermark_seq: item.seq,
        pending_kind: null,
        pending_seq: null,
        pending_message_id: null,
        attempt: 0,
        ...(succeeded
          ? {
              consecutive_giveups: 0,
              last_delivery_at: now,
              last_error: null,
              ...(item.kind === "gap"
                ? { gap_pending: 0, gap_cursor: null }
                : {}),
            }
          : { last_error: errorCategory }),
        next_delivery_at: hasMore ? now : null,
      })
      .where(guard)
      .run();
  }

  private recordDeliveryFailure(
    current: SubscriptionRow,
    item: PreparedDelivery,
    guard: ReturnType<typeof and>,
    category: FailureCategory,
    now: number
  ): SubscriptionRow | null {
    const nextAttempt = current.attempt + 1;
    if (nextAttempt < maxAttemptsPerDelivery) {
      const backoff = baseBackoffMs * 2 ** (nextAttempt - 1);
      this.db
        .update(eventSubscriptions)
        .set({
          attempt: nextAttempt,
          last_error: category,
          next_delivery_at: now + backoff,
        })
        .where(guard)
        .run();
      return null;
    }
    const giveups = current.consecutive_giveups + 1;
    if (giveups >= maxConsecutiveGiveups) {
      this.db.delete(eventSubscriptions).where(guard).run();
      return current;
    }
    const meta = this.ensureMeta();
    const foldToSeq = meta.next_seq;
    const hasBacklog = foldToSeq > item.seq;
    this.db
      .update(eventSubscriptions)
      .set({
        watermark_seq: hasBacklog ? item.seq : foldToSeq,
        pending_kind: hasBacklog ? "gap" : null,
        pending_seq: hasBacklog ? foldToSeq : null,
        pending_message_id: null,
        attempt: 0,
        consecutive_giveups: giveups,
        last_error: category,
        gap_pending: 1,
        gap_cursor: formatCursor(meta.epoch, foldToSeq),
        next_delivery_at: hasBacklog ? now + baseBackoffMs : null,
      })
      .where(guard)
      .run();
    return null;
  }

  private applyDeliveryOutcome(
    item: PreparedDelivery,
    result: { ok: boolean; status?: number; category?: FailureCategory },
    now: number
  ): SubscriptionRow | null {
    return this.db.transaction(() => {
      const guard = and(
        eq(eventSubscriptions.id, item.sub.id),
        eq(eventSubscriptions.generation, item.sub.generation),
        eq(eventSubscriptions.pending_message_id, item.messageId)
      );
      const current = this.db
        .select()
        .from(eventSubscriptions)
        .where(guard)
        .get();
      if (!current) {
        return null;
      }
      if (result.ok) {
        this.completeDelivered(current, item, guard, now, null);
        return null;
      }
      if (result.status === 410) {
        this.db.delete(eventSubscriptions).where(guard).run();
        return null;
      }
      const category = result.category ?? "network_error";
      if (result.status === 413) {
        this.completeDelivered(current, item, guard, now, category);
        return null;
      }
      return this.recordDeliveryFailure(current, item, guard, category, now);
    });
  }

  private nextAlarmTimestamp(): number | null {
    const subRow = this.db
      .select({
        due: sql<number | null>`min(${eventSubscriptions.next_delivery_at})`,
        expiry: sql<number | null>`min(${eventSubscriptions.expires_at})`,
      })
      .from(eventSubscriptions)
      .get();
    const eventRow = this.db
      .select({ oldest: sql<number | null>`min(${storedEvents.occurred_at})` })
      .from(storedEvents)
      .get();
    const verRow = this.db
      .select({
        expiry: sql<number | null>`min(${eventVerifications.expires_at})`,
      })
      .from(eventVerifications)
      .get();
    const candidates = [
      subRow?.due,
      subRow?.expiry,
      offsetRetention(eventRow?.oldest),
      verRow?.expiry,
    ].filter((value): value is number => typeof value === "number");
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }

  private async scheduleNextAlarm(): Promise<void> {
    const next = this.nextAlarmTimestamp();
    const current = await this.ctx.storage.getAlarm();
    if (next === null) {
      if (current !== null) {
        await this.ctx.storage.deleteAlarm();
      }
      return;
    }
    if (current === null || current > next || current <= Date.now()) {
      await this.ctx.storage.setAlarm(next);
    }
  }
}
