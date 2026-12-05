// Idempotent adoption is deliberate: existing brokers already have this exact
// WITHOUT ROWID table. Drizzle records the migration without rebuilding it.
export default {
  migrations: {
    "19700101000000_calls": `CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY, app_id TEXT NOT NULL, user_id TEXT NOT NULL,
    operation TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
    started_at INTEGER NOT NULL, finished_at INTEGER
  ) WITHOUT ROWID;
  --> statement-breakpoint
  CREATE INDEX IF NOT EXISTS calls_started ON calls(started_at);`,
    // Agent rows logged user_id as "agent:<agentId>"; rows from removed apps
    // have no agent and are dropped. Keeping the ids keeps duplicate refusal.
    "20261110000000_agent_calls": `CREATE TABLE agent_calls (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, operation TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER) WITHOUT ROWID;
    --> statement-breakpoint
    INSERT INTO agent_calls SELECT id, substr(user_id, 7), operation, kind, status, started_at, finished_at FROM calls WHERE user_id LIKE 'agent:%';
    --> statement-breakpoint
    DROP TABLE calls;
    --> statement-breakpoint
    ALTER TABLE agent_calls RENAME TO calls;
    --> statement-breakpoint
    CREATE INDEX calls_started ON calls(started_at);`,
    // Jobs move here from D1's offline_jobs. Their old call-log rows pointed at
    // D1 and are dropped; direct calls keep their status, which jobs no longer
    // write. Rebuilt because SQLite can't drop NOT NULL in place.
    "20261121000000_jobs": `CREATE TABLE calls_next (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, operation TEXT NOT NULL, kind TEXT NOT NULL, status TEXT, started_at INTEGER NOT NULL, finished_at INTEGER) WITHOUT ROWID;
    --> statement-breakpoint
    INSERT INTO calls_next SELECT id, agent_id, operation, kind, status, started_at, finished_at FROM calls WHERE kind = 'direct';
    --> statement-breakpoint
    DROP TABLE calls;
    --> statement-breakpoint
    ALTER TABLE calls_next RENAME TO calls;
    --> statement-breakpoint
    CREATE INDEX calls_started ON calls(started_at);
    --> statement-breakpoint
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, grant_id TEXT NOT NULL,
      operation TEXT NOT NULL, args TEXT,
      status TEXT NOT NULL CHECK (status IN ('queued','dispatched','completed','cancelled','expired','failed','outcome_unknown')),
      origin TEXT, error TEXT, progress TEXT,
      submitted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      dispatched_at INTEGER, updated_at INTEGER NOT NULL, retain_until INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX jobs_status ON jobs(status, submitted_at);
    --> statement-breakpoint
    CREATE INDEX jobs_retention ON jobs(retain_until);
    --> statement-breakpoint
    CREATE TABLE job_results (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      reply TEXT, in_r2 INTEGER NOT NULL DEFAULT 0
    );`,
    // Renames job status `dispatched` to `running`, the word a call's handoff already uses.
    // SQLite can't change a CHECK in place. Foreign keys are always on in a
    // Durable Object, so dropping `jobs` would cascade into `job_results`:
    // both tables are rebuilt and the results are dropped first.
    "20261122000000_running_jobs": `CREATE TABLE jobs_next (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, grant_id TEXT NOT NULL,
      operation TEXT NOT NULL, args TEXT,
      status TEXT NOT NULL CHECK (status IN ('queued','running','completed','cancelled','expired','failed','outcome_unknown')),
      origin TEXT, error TEXT, progress TEXT,
      submitted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      dispatched_at INTEGER, updated_at INTEGER NOT NULL, retain_until INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE TABLE job_results_next (
      job_id TEXT PRIMARY KEY REFERENCES jobs_next(id) ON DELETE CASCADE,
      reply TEXT, in_r2 INTEGER NOT NULL DEFAULT 0
    );
    --> statement-breakpoint
    INSERT INTO jobs_next SELECT id, agent_id, grant_id, operation, args, CASE status WHEN 'dispatched' THEN 'running' ELSE status END, origin, error, progress, submitted_at, expires_at, dispatched_at, updated_at, retain_until FROM jobs;
    --> statement-breakpoint
    INSERT INTO job_results_next SELECT job_id, reply, in_r2 FROM job_results;
    --> statement-breakpoint
    DROP TABLE job_results;
    --> statement-breakpoint
    DROP TABLE jobs;
    --> statement-breakpoint
    ALTER TABLE jobs_next RENAME TO jobs;
    --> statement-breakpoint
    ALTER TABLE job_results_next RENAME TO job_results;
    --> statement-breakpoint
    CREATE INDEX jobs_status ON jobs(status, submitted_at);
    --> statement-breakpoint
    CREATE INDEX jobs_retention ON jobs(retain_until);`,
    // Transfers move here from D1's bulk_* tables, which are dropped without
    // carrying rows forward: a transfer lasts an hour and its R2 key changes.
    "20261123000000_transfers": `CREATE TABLE transfers (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('export','upload')),
      status TEXT NOT NULL CHECK (status IN ('pending','initializing','uploading','completing','ready','delivering','completed','cancelled','failed','expired')),
      upload_id TEXT, capability_hash TEXT NOT NULL, size INTEGER, error TEXT,
      policy_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX transfers_expiry ON transfers(expires_at);
    --> statement-breakpoint
    CREATE TABLE transfer_parts (
      transfer_id TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
      part_number INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL, PRIMARY KEY (transfer_id, part_number)
    );
    --> statement-breakpoint
    CREATE TABLE transfer_links (
      token_hash TEXT PRIMARY KEY,
      transfer_id TEXT NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX transfer_links_expiry ON transfer_links(expires_at);
    --> statement-breakpoint
    CREATE INDEX transfer_links_transfer ON transfer_links(transfer_id);`,
    // Transfers queue on the broker: adds `queued`, the path and origin the
    // queue dispatches with, and a nullable capability. Foreign keys are
    // always on, so parts and links are rebuilt with their parent. Rows from
    // before carry an empty path and origin; they last at most an hour.
    "20261124000000_transfer_queue": `CREATE TABLE transfers_next (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('export','upload')),
      status TEXT NOT NULL CHECK (status IN ('queued','pending','initializing','uploading','completing','ready','delivering','completed','cancelled','failed','expired')),
      path TEXT NOT NULL, origin TEXT NOT NULL,
      upload_id TEXT, capability_hash TEXT, size INTEGER, error TEXT,
      policy_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE TABLE transfer_parts_next (
      transfer_id TEXT NOT NULL REFERENCES transfers_next(id) ON DELETE CASCADE,
      part_number INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL, PRIMARY KEY (transfer_id, part_number)
    );
    --> statement-breakpoint
    CREATE TABLE transfer_links_next (
      token_hash TEXT PRIMARY KEY,
      transfer_id TEXT NOT NULL REFERENCES transfers_next(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    --> statement-breakpoint
    INSERT INTO transfers_next SELECT id, agent_id, direction, status, '', '', upload_id, capability_hash, size, error, policy_hash, expires_at, created_at FROM transfers;
    --> statement-breakpoint
    INSERT INTO transfer_parts_next SELECT transfer_id, part_number, etag, bytes, sha256 FROM transfer_parts;
    --> statement-breakpoint
    INSERT INTO transfer_links_next SELECT token_hash, transfer_id, expires_at FROM transfer_links;
    --> statement-breakpoint
    DROP TABLE transfer_links;
    --> statement-breakpoint
    DROP TABLE transfer_parts;
    --> statement-breakpoint
    DROP TABLE transfers;
    --> statement-breakpoint
    ALTER TABLE transfers_next RENAME TO transfers;
    --> statement-breakpoint
    ALTER TABLE transfer_parts_next RENAME TO transfer_parts;
    --> statement-breakpoint
    ALTER TABLE transfer_links_next RENAME TO transfer_links;
    --> statement-breakpoint
    CREATE INDEX transfers_expiry ON transfers(expires_at);
    --> statement-breakpoint
    CREATE INDEX transfer_links_expiry ON transfer_links(expires_at);
    --> statement-breakpoint
    CREATE INDEX transfer_links_transfer ON transfer_links(transfer_id);`,
    // Analytics: whether a job began as a direct call, and per agent the
    // labels and once-only markers broker-side milestones need. Rows from
    // before carry no labels; their milestones are skipped.
    "20261125000000_agent_activity": `ALTER TABLE jobs ADD COLUMN mode TEXT NOT NULL DEFAULT 'queued' CHECK (mode IN ('queued','direct'));
    --> statement-breakpoint
    CREATE TABLE agent_activity (
      agent_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, approved_at INTEGER,
      client TEXT NOT NULL, agent_kind TEXT NOT NULL,
      first_work_grant_id TEXT, active_day INTEGER
    ) WITHOUT ROWID;`,
    "20261126000000_event_outbox": `ALTER TABLE transfers ADD COLUMN grant_id TEXT;
    --> statement-breakpoint
    CREATE TABLE event_outbox (
      event_key TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX event_outbox_due ON event_outbox(next_attempt_at);`,
    // Parts stream to R2 without a per-part checksum.
    "20261201000000_drop_part_sha256": `ALTER TABLE transfer_parts DROP COLUMN sha256;`,
  },
};
