-- A device claim reserves the pairing before its grant is inserted. If a
-- human cancels in that interval, the late grant must inherit revocation.
CREATE TRIGGER guest_connection_cancelled_grant
AFTER INSERT ON grants
WHEN EXISTS (
  SELECT 1 FROM connection_requests r
  WHERE r.app_id = NEW.app_id AND r.user_id = NEW.user_id
    AND r.cancelled_at IS NOT NULL
)
BEGIN
  UPDATE grants SET revoked_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
