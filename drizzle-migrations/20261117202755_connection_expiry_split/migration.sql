-- Rename in place to retain folder rules, foreign keys and the insert trigger.
-- Replace the idle trigger installed by 0032 before renaming its deadline column.
DROP TRIGGER connections_idle;--> statement-breakpoint
ALTER TABLE connections RENAME COLUMN expires_at TO setup_expires_at;--> statement-breakpoint
ALTER TABLE connections ADD COLUMN access_expires_at integer;--> statement-breakpoint
UPDATE connections
SET access_expires_at = CASE WHEN status='pending' THEN requested_expires_at ELSE setup_expires_at END,
    setup_expires_at = CASE WHEN status='pending' THEN setup_expires_at END;--> statement-breakpoint
ALTER TABLE connections DROP COLUMN requested_expires_at;--> statement-breakpoint
DROP INDEX connections_expiry;--> statement-breakpoint
CREATE INDEX connections_setup_expiry ON connections (status, setup_expires_at);--> statement-breakpoint
CREATE INDEX connections_access_expiry ON connections (status, access_expires_at);--> statement-breakpoint
CREATE TRIGGER connections_idle AFTER UPDATE OF status,setup_expires_at,access_expires_at ON connections BEGIN
  UPDATE agents SET idle_since=CASE
    WHEN EXISTS(SELECT 1 FROM connections c WHERE c.agent_id=NEW.agent_id AND c.status IN ('pending','active') AND (CASE WHEN c.status='pending' THEN c.setup_expires_at>unixepoch('subsec')*1000 ELSE c.access_expires_at IS NULL OR c.access_expires_at>unixepoch('subsec')*1000 END)) THEN NULL
    ELSE (SELECT MAX(CASE WHEN c.status='ended' THEN MIN(c.ended_at,COALESCE(c.access_expires_at,c.ended_at)) WHEN c.status='pending' THEN c.setup_expires_at ELSE c.access_expires_at END) FROM connections c WHERE c.agent_id=NEW.agent_id)
    END WHERE id=NEW.agent_id AND kind='anonymous_oauth';
END;
