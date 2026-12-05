ALTER TABLE connection_requests ADD COLUMN account_id TEXT REFERENCES auth_user(id);
DROP TRIGGER guest_connection_cancelled_grant;
CREATE TRIGGER guest_connection_cancelled_grant
AFTER INSERT ON grants
WHEN EXISTS (
  SELECT 1 FROM connection_requests r WHERE r.app_id=NEW.app_id
    AND r.user_id=NEW.user_id AND r.cancelled_at IS NOT NULL AND r.account_id IS NULL
)
BEGIN
  UPDATE grants SET revoked_at=CURRENT_TIMESTAMP WHERE id=NEW.id;
END;

INSERT OR IGNORE INTO organizations(id,name) VALUES('ezremote-internal','ezremote');
INSERT OR IGNORE INTO apps(id,organization_id,name,token_hash)
VALUES('ezremote-internal','ezremote-internal','ezremote','unused-internal-credential');
