-- Removing this constraint preserves compatibility with the old Worker.
PRAGMA defer_foreign_keys = true;
CREATE TABLE offline_jobs_new (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  credential_access_hash TEXT NOT NULL,
  credential_resource TEXT,
  credential_connection_id TEXT,
  credential_expires_at INTEGER NOT NULL,
  grant_id TEXT NOT NULL,
  grant_expires_at INTEGER,
  operation TEXT NOT NULL,
  args TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  submitted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  retain_until INTEGER NOT NULL,
  reply TEXT,
  error TEXT,
  origin TEXT,
  updated_at INTEGER
);
INSERT INTO offline_jobs_new SELECT * FROM offline_jobs;
DROP TABLE offline_jobs;
ALTER TABLE offline_jobs_new RENAME TO offline_jobs;
CREATE INDEX offline_jobs_device_status ON offline_jobs(device_id, status, submitted_at);
CREATE INDEX offline_jobs_retention ON offline_jobs(retain_until);
