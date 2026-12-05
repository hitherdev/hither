ALTER TABLE account_agents ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE account_agents ADD COLUMN client_name TEXT;
ALTER TABLE account_agents ADD COLUMN last_seen_at INTEGER;
