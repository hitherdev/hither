-- OAuth dispatch checks require 0012 OAuth connection schema before deployment.
CREATE TABLE offline_jobs (
  id TEXT PRIMARY KEY REFERENCES operations(id),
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
  error TEXT
);
CREATE INDEX offline_jobs_device_status ON offline_jobs(device_id, status, submitted_at);
CREATE INDEX offline_jobs_retention ON offline_jobs(retain_until);
