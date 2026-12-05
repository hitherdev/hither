ALTER TABLE pairings ADD COLUMN access_expires_at INTEGER;
ALTER TABLE pairings ADD COLUMN renewal_hash TEXT;
ALTER TABLE pairings ADD COLUMN renewal_until INTEGER;
ALTER TABLE grants ADD COLUMN expires_at INTEGER;
CREATE INDEX grants_expiry ON grants(expires_at);
