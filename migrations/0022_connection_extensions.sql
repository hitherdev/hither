ALTER TABLE connections ADD COLUMN extension_requested_at INTEGER;
ALTER TABLE connections ADD COLUMN extension_requested_by_account TEXT REFERENCES auth_user(id);
ALTER TABLE connections ADD COLUMN extension_last_requested_at INTEGER;
ALTER TABLE agents ADD COLUMN connection_day INTEGER;
ALTER TABLE agents ADD COLUMN connections_today INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER connections_created AFTER INSERT ON connections BEGIN
  UPDATE agents SET idle_since=NULL,
    connections_today=CASE WHEN connection_day=CAST(NEW.created_at_ms/86400000 AS INTEGER) THEN connections_today+1 ELSE 1 END,
    connection_day=CAST(NEW.created_at_ms/86400000 AS INTEGER)
  WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER connections_idle AFTER UPDATE OF status,expires_at ON connections BEGIN
  UPDATE agents SET idle_since=CASE
    WHEN EXISTS(SELECT 1 FROM connections c WHERE c.user_id=NEW.user_id AND c.status IN ('pending','active') AND (c.expires_at IS NULL OR c.expires_at>unixepoch('subsec')*1000)) THEN NULL
    ELSE (SELECT MAX(CASE WHEN c.status='ended' THEN MIN(c.ended_at,COALESCE(c.expires_at,c.ended_at)) ELSE c.expires_at END) FROM connections c WHERE c.user_id=NEW.user_id)
    END WHERE user_id=NEW.user_id AND kind='anonymous_oauth';
END;

UPDATE agents SET connection_day=CAST(unixepoch('subsec')*1000/86400000 AS INTEGER),
  connections_today=(SELECT count(*) FROM connections c WHERE c.user_id=agents.user_id AND CAST(c.created_at_ms/86400000 AS INTEGER)=CAST(unixepoch('subsec')*1000/86400000 AS INTEGER));
