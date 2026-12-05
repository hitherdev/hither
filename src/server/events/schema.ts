import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const eventMeta = sqliteTable(
  "meta",
  {
    id: integer("id").primaryKey(),
    epoch: text("epoch").notNull(),
    next_seq: integer("next_seq").notNull().default(0),
    next_generation: integer("next_generation").notNull().default(0),
    terminated_at: integer("terminated_at").notNull().default(0),
    agent_id: text("agent_id"),
    /** The webhook list last written to D1 `agents.event_webhooks_json`. */
    synced_webhooks_json: text("synced_webhooks_json"),
  },
  () => [check("meta_singleton", sql.raw("id = 1"))]
);

export const storedEvents = sqliteTable(
  "events",
  {
    seq: integer("seq").primaryKey(),
    event_key: text("event_key").notNull().unique(),
    event_id: text("event_id").notNull(),
    connection_id: text("connection_id"),
    device_id: text("device_id"),
    type: text("type").notNull(),
    occurred_at: integer("occurred_at").notNull(),
    data_json: text("data_json").notNull(),
  },
  (t) => [
    index("events_type_seq").on(t.type, t.seq),
    index("events_age").on(t.occurred_at),
  ]
);

export const eventSubscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    generation: integer("generation").notNull(),
    name: text("name").notNull(),
    args_json: text("args_json").notNull(),
    url: text("url").notNull(),
    url_host: text("url_host").notNull(),
    secret: text("secret").notNull(),
    prev_secret: text("prev_secret"),
    prev_secret_until: integer("prev_secret_until"),
    expires_at: integer("expires_at").notNull(),
    watermark_seq: integer("watermark_seq").notNull(),
    last_delivery_at: integer("last_delivery_at"),
    last_error: text("last_error"),
    gap_pending: integer("gap_pending").notNull().default(0),
    gap_cursor: text("gap_cursor"),
    pending_kind: text("pending_kind"),
    pending_seq: integer("pending_seq"),
    pending_message_id: text("pending_message_id"),
    attempt: integer("attempt").notNull().default(0),
    consecutive_giveups: integer("consecutive_giveups").notNull().default(0),
    next_delivery_at: integer("next_delivery_at"),
  },
  (t) => [
    index("subscriptions_due")
      .on(t.next_delivery_at)
      .where(sql.raw("next_delivery_at IS NOT NULL")),
    index("subscriptions_expiry").on(t.expires_at),
  ]
);

export const eventVerifications = sqliteTable(
  "verifications",
  {
    url: text("url").primaryKey(),
    status: text("status", { enum: ["verified", "failed"] }).notNull(),
    category: text("category"),
    expires_at: integer("expires_at").notNull(),
  },
  () => [
    check(
      "verifications_status_check",
      sql.raw("status IN ('verified','failed')")
    ),
  ]
);
