ALTER TABLE connection_requests ADD COLUMN claimed_at INTEGER;
ALTER TABLE device_enrollments ADD COLUMN access_duration_seconds INTEGER NOT NULL DEFAULT 86400;
ALTER TABLE offline_jobs ADD COLUMN origin TEXT;
ALTER TABLE offline_jobs ADD COLUMN updated_at INTEGER;
