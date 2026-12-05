export default {
  migrations: {
    "20261125000000_agent_events": `CREATE TABLE meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      epoch TEXT NOT NULL,
      next_seq INTEGER NOT NULL DEFAULT 0,
      next_generation INTEGER NOT NULL DEFAULT 0,
      terminated_at INTEGER NOT NULL DEFAULT 0,
      agent_id TEXT,
      synced_webhooks_json TEXT
    );
    --> statement-breakpoint
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY,
      event_key TEXT NOT NULL UNIQUE,
      event_id TEXT NOT NULL,
      connection_id TEXT,
      device_id TEXT,
      type TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      data_json TEXT NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX events_type_seq ON events(type, seq);
    --> statement-breakpoint
    CREATE INDEX events_age ON events(occurred_at);
    --> statement-breakpoint
    CREATE TABLE subscriptions (
      id TEXT PRIMARY KEY,
      generation INTEGER NOT NULL,
      name TEXT NOT NULL,
      args_json TEXT NOT NULL,
      url TEXT NOT NULL,
      url_host TEXT NOT NULL,
      secret TEXT NOT NULL,
      prev_secret TEXT,
      prev_secret_until INTEGER,
      expires_at INTEGER NOT NULL,
      watermark_seq INTEGER NOT NULL,
      last_delivery_at INTEGER,
      last_error TEXT,
      gap_pending INTEGER NOT NULL DEFAULT 0,
      gap_cursor TEXT,
      pending_kind TEXT,
      pending_seq INTEGER,
      pending_message_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 0,
      consecutive_giveups INTEGER NOT NULL DEFAULT 0,
      next_delivery_at INTEGER
    );
    --> statement-breakpoint
    CREATE INDEX subscriptions_due ON subscriptions(next_delivery_at) WHERE next_delivery_at IS NOT NULL;
    --> statement-breakpoint
    CREATE INDEX subscriptions_expiry ON subscriptions(expires_at);
    --> statement-breakpoint
    CREATE TABLE verifications (
      url TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('verified','failed')),
      category TEXT,
      expires_at INTEGER NOT NULL
    );`,
  },
};
