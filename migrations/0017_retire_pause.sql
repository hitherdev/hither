-- Pause was removed. Devices paused by a person resume; devices retired by
-- `ezremote revoke` keep paused = 1, which now only marks a retired device.
UPDATE devices SET paused = 0
WHERE paused = 1
  AND EXISTS (
    SELECT 1 FROM grants g
    WHERE g.device_id = devices.id AND g.revoked_at IS NULL
  );
