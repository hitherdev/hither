ALTER TABLE device_enrollments ADD COLUMN connection_request_id TEXT REFERENCES connection_requests(id) ON DELETE SET NULL;
