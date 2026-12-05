import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import type { OperationProgress } from "../../shared/protocol";

// One computer's broker SQLite. Migrations live in call-migrations.ts.

/**
 * Every call the computer was asked to run, direct or job, keyed by its call
 * ID. `status` belongs to direct calls; a job's status lives in `jobs` until
 * the job is pruned, when its final status moves here.
 */
export const calls = sqliteTable(
  "calls",
  {
    id: text("id").primaryKey(),
    agent_id: text("agent_id").notNull(),
    operation: text("operation").notNull(),
    kind: text("kind", { enum: ["direct", "job"] }).notNull(),
    status: text("status"),
    started_at: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finished_at: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("calls_started").on(t.started_at)]
);

const jobStatuses = [
  "queued",
  "running",
  "completed",
  "cancelled",
  "expired",
  "failed",
  "outcome_unknown",
] as const;

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    agent_id: text("agent_id").notNull(),
    grant_id: text("grant_id").notNull(),
    operation: text("operation").notNull(),
    // Already JSON-encoded and size-checked; decoded only at dispatch.
    args: text("args"),
    status: text("status", { enum: jobStatuses }).notNull(),
    origin: text("origin"),
    error: text("error"),
    progress: text("progress", { mode: "json" }).$type<OperationProgress>(),
    submitted_at: integer("submitted_at", { mode: "timestamp_ms" }).notNull(),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    dispatched_at: integer("dispatched_at", { mode: "timestamp_ms" }),
    updated_at: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    retain_until: integer("retain_until", { mode: "timestamp_ms" }).notNull(),
    /** `direct` when a running direct call became this job. */
    mode: text("mode", { enum: ["queued", "direct"] })
      .notNull()
      .default("queued"),
  },
  (t) => [
    index("jobs_status").on(t.status, t.submitted_at),
    index("jobs_retention").on(t.retain_until),
    check(
      "jobs_status_check",
      sql.raw(
        `status IN (${jobStatuses.map((status) => `'${status}'`).join(",")})`
      )
    ),
  ]
);

/** A finished job's reply. Over the row limit, the reply is in R2 instead. */
export const jobResults = sqliteTable("job_results", {
  job_id: text("job_id")
    .primaryKey()
    .references(() => jobs.id, { onDelete: "cascade" }),
  reply: text("reply"),
  in_r2: integer("in_r2", { mode: "boolean" }).notNull().default(false),
});

const transferStatuses = [
  "queued",
  "pending",
  "initializing",
  "uploading",
  "completing",
  "ready",
  "delivering",
  "completed",
  "cancelled",
  "failed",
  "expired",
] as const;

/**
 * Staged R2 transfer keyed by its starting call ID (`objectKey(id)`).
 * `capability_hash` gates the active endpoint (null when none may act), and
 * `expires_at` holds the deadline derived by `transferDeadline`.
 */
export const transfers = sqliteTable(
  "transfers",
  {
    id: text("id").primaryKey(),
    agent_id: text("agent_id").notNull(),
    grant_id: text("grant_id"),
    direction: text("direction", { enum: ["export", "upload"] }).notNull(),
    status: text("status", { enum: transferStatuses }).notNull(),
    path: text("path").notNull(),
    origin: text("origin").notNull(),
    upload_id: text("upload_id"),
    capability_hash: text("capability_hash"),
    size: integer("size"),
    error: text("error"),
    policy_hash: text("policy_hash").notNull(),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    created_at: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("transfers_expiry").on(t.expires_at),
    check(
      "transfers_status_check",
      sql.raw(
        `status IN (${transferStatuses.map((status) => `'${status}'`).join(",")})`
      )
    ),
    check(
      "transfers_direction_check",
      sql.raw("direction IN ('export','upload')")
    ),
  ]
);

export const transferParts = sqliteTable(
  "transfer_parts",
  {
    transfer_id: text("transfer_id")
      .notNull()
      .references(() => transfers.id, { onDelete: "cascade" }),
    part_number: integer("part_number").notNull(),
    etag: text("etag").notNull(),
    bytes: integer("bytes").notNull(),
  },
  (t) => [primaryKey({ columns: [t.transfer_id, t.part_number] })]
);

/** Short-lived export download links, stored as token hashes. */
export const transferLinks = sqliteTable(
  "transfer_links",
  {
    token_hash: text("token_hash").primaryKey(),
    transfer_id: text("transfer_id")
      .notNull()
      .references(() => transfers.id, { onDelete: "cascade" }),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("transfer_links_expiry").on(t.expires_at),
    index("transfer_links_transfer").on(t.transfer_id),
  ]
);

/**
 * Per agent on this computer: the labels its last call carried and the
 * once-only markers for analytics milestones (first work per connection,
 * one active day per UTC day).
 */
export const agentActivity = sqliteTable("agent_activity", {
  agent_id: text("agent_id").primaryKey(),
  grant_id: text("grant_id").notNull(),
  approved_at: integer("approved_at", { mode: "timestamp_ms" }),
  client: text("client").notNull(),
  agent_kind: text("agent_kind").notNull(),
  first_work_grant_id: text("first_work_grant_id"),
  active_day: integer("active_day"),
});
/** Outbox rows written atomically with terminal job and transfer moves. */
export const eventOutbox = sqliteTable(
  "event_outbox",
  {
    event_key: text("event_key").primaryKey(),
    agent_id: text("agent_id").notNull(),
    payload_json: text("payload_json").notNull(),
    created_at: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    next_attempt_at: integer("next_attempt_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (t) => [index("event_outbox_due").on(t.next_attempt_at)]
);
