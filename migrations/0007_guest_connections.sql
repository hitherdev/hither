CREATE TABLE connection_requests (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  pairing_id TEXT NOT NULL UNIQUE REFERENCES pairings(id),
  agent_name TEXT NOT NULL,
  poll_hash TEXT NOT NULL UNIQUE,
  human_hash TEXT NOT NULL UNIQUE,
  credential_hash TEXT NOT NULL UNIQUE,
  operations TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  access_expires_at INTEGER NOT NULL,
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX connection_requests_expiry ON connection_requests(expires_at);
CREATE TABLE connection_request_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
