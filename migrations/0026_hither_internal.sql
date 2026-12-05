-- Add the renamed identity before moving references. Keep the old parents for
-- rollback: a Worker using the previous default may still insert against them.
-- Remove those parents only in a later release, after that rollback is retired
-- and after checking every referencing table is empty for the old IDs.
INSERT INTO organizations(id, name)
VALUES ('hither-internal', 'hither') ON CONFLICT(id) DO NOTHING;
INSERT INTO apps(id, organization_id, name, token_hash)
VALUES ('hither-internal', 'hither-internal', 'hither', 'unused-hither-internal-credential')
ON CONFLICT(id) DO NOTHING;

UPDATE apps SET organization_id = 'hither-internal' WHERE organization_id = 'ezremote-internal';
UPDATE users SET app_id = 'hither-internal' WHERE app_id = 'ezremote-internal';
UPDATE agent_tokens SET app_id = 'hither-internal' WHERE app_id = 'ezremote-internal';
UPDATE bulk_transfers SET app_id = 'hither-internal' WHERE app_id = 'ezremote-internal';
UPDATE connections SET app_id = 'hither-internal' WHERE app_id = 'ezremote-internal';
