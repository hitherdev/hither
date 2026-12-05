CREATE TABLE bulk_transfers (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  credential_hash TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('export', 'upload')),
  status TEXT NOT NULL DEFAULT 'pending',
  object_key TEXT NOT NULL UNIQUE,
  upload_id TEXT,
  capability_hash TEXT NOT NULL,
  size INTEGER,
  error TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX bulk_transfers_expiry ON bulk_transfers(expires_at);
CREATE TABLE bulk_parts (
  transfer_id TEXT NOT NULL REFERENCES bulk_transfers(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL,
  etag TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (transfer_id, part_number)
);
CREATE TABLE bulk_links (
  token_hash TEXT PRIMARY KEY,
  transfer_id TEXT NOT NULL REFERENCES bulk_transfers(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX bulk_links_expiry ON bulk_links(expires_at);
