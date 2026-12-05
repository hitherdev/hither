-- Files permissions become scopes: read and write each "off", "selected" or
-- "all". A connection's old file_mode becomes the scope of whichever of read
-- and write it had on. Requests and computer-wide limits had no folder mode,
-- so on becomes "all". file_mode stays until the next release drops it.
UPDATE connections SET permissions = json_set(permissions,
  '$.read', CASE WHEN json_extract(permissions, '$.read') THEN file_mode ELSE 'off' END,
  '$.write', CASE WHEN json_extract(permissions, '$.write') THEN file_mode ELSE 'off' END)
WHERE json_type(permissions, '$.read') IN ('true', 'false');
--> statement-breakpoint
UPDATE connections SET requested_permissions = json_set(requested_permissions,
  '$.read', CASE WHEN json_extract(requested_permissions, '$.read') THEN 'all' ELSE 'off' END,
  '$.write', CASE WHEN json_extract(requested_permissions, '$.write') THEN 'all' ELSE 'off' END)
WHERE json_type(requested_permissions, '$.read') IN ('true', 'false');
--> statement-breakpoint
UPDATE device_accounts SET permissions = json_set(permissions,
  '$.read', CASE WHEN json_extract(permissions, '$.read') THEN 'all' ELSE 'off' END,
  '$.write', CASE WHEN json_extract(permissions, '$.write') THEN 'all' ELSE 'off' END)
WHERE permissions IS NOT NULL AND json_type(permissions, '$.read') IN ('true', 'false');
