-- Permission lists become the five choices a person makes. What an agent
-- asked for stays what it asked for; the approved choices keep their Terminal
-- mode. A computer's account limit keeps full Terminal as its ceiling.
PRAGMA defer_foreign_keys = ON;
ALTER TABLE `connections` RENAME COLUMN `requested_operations` TO `requested_permissions`;
ALTER TABLE `connections` RENAME COLUMN `operations` TO `permissions`;
ALTER TABLE `device_accounts` RENAME COLUMN `operations` TO `permissions`;
UPDATE connections SET requested_permissions = json_object('read', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(requested_permissions) WHERE value IN ('files.read','files.list','files.stat','files.search','bulk.export')) THEN 'true' ELSE 'false' END), 'write', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(requested_permissions) WHERE value IN ('files.write','files.edit','bulk.upload','bulk.import')) THEN 'true' ELSE 'false' END), 'terminal', CASE WHEN EXISTS (SELECT 1 FROM json_each(requested_permissions) WHERE value IN ('shell.exec','shell.start','shell.read','shell.write','shell.status','shell.kill','shell.list')) THEN 'sandboxed' ELSE 'off' END, 'browser', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(requested_permissions) WHERE value IN ('browser.call')) THEN 'true' ELSE 'false' END), 'mcp', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(requested_permissions) WHERE value IN ('mcp.servers','mcp.tools','mcp.call')) THEN 'true' ELSE 'false' END)), permissions = json_object('read', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('files.read','files.list','files.stat','files.search','bulk.export')) THEN 'true' ELSE 'false' END), 'write', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('files.write','files.edit','bulk.upload','bulk.import')) THEN 'true' ELSE 'false' END), 'terminal', CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('shell.exec','shell.start','shell.read','shell.write','shell.status','shell.kill','shell.list')) THEN CASE WHEN requested_expires_at IS NOT NULL THEN 'sandboxed' ELSE shell_mode END ELSE 'off' END, 'browser', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('browser.call')) THEN 'true' ELSE 'false' END), 'mcp', CASE WHEN requested_expires_at IS NOT NULL THEN json('false') ELSE json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('mcp.servers','mcp.tools','mcp.call')) THEN 'true' ELSE 'false' END) END);
UPDATE device_accounts SET permissions = json_object('read', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('files.read','files.list','files.stat','files.search','bulk.export')) THEN 'true' ELSE 'false' END), 'write', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('files.write','files.edit','bulk.upload','bulk.import')) THEN 'true' ELSE 'false' END), 'terminal', CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('shell.exec','shell.start','shell.read','shell.write','shell.status','shell.kill','shell.list')) THEN 'full' ELSE 'off' END, 'browser', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('browser.call')) THEN 'true' ELSE 'false' END), 'mcp', json(CASE WHEN EXISTS (SELECT 1 FROM json_each(permissions) WHERE value IN ('mcp.servers','mcp.tools','mcp.call')) THEN 'true' ELSE 'false' END)) WHERE permissions IS NOT NULL;
CREATE TABLE _0029_connection_folders AS SELECT * FROM connection_folders;
DELETE FROM connection_folders;
CREATE TABLE `__new_connections` (
	`id` text PRIMARY KEY,
	`agent_id` text NOT NULL,
	`device_id` text,
	`status` text NOT NULL,
	`ended_reason` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`approved_at` integer,
	`ended_at` integer,
	`expires_at` integer,
	`requested_expires_at` integer,
	`setup_key_hash` text UNIQUE,
	`pairing_code_hash` text UNIQUE,
	`pairing_inspected_at` integer,
	`pairing_used_at` integer,
	`requested_permissions` text NOT NULL,
	`permissions` text NOT NULL,
	`file_mode` text DEFAULT 'all' NOT NULL,
	`mcp_servers` text,
	`extension_requested_at` integer,
	`extension_requested_by_account` text,
	`extension_last_requested_at` integer,
	CONSTRAINT `fk_connections_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `connections_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `connections_extension_requested_by_account_auth_user_id_fk` FOREIGN KEY (`extension_requested_by_account`) REFERENCES `auth_user`(`id`),
	CONSTRAINT "connections_check_0" CHECK(status IN ('pending','active','ended')),
	CONSTRAINT "connections_check_1" CHECK(ended_reason IN ('cancelled','denied','revoked','expired','computer_removed')),
	CONSTRAINT "connections_check_2" CHECK(file_mode IN ('all','selected')),
	CONSTRAINT "connections_check_4" CHECK(status!='active' OR (device_id IS NOT NULL AND approved_at IS NOT NULL)),
	CONSTRAINT "connections_check_5" CHECK((status='ended' AND ended_reason IS NOT NULL AND ended_at IS NOT NULL) OR
        (status!='ended' AND ended_reason IS NULL AND ended_at IS NULL)),
	CONSTRAINT "connections_check_6" CHECK(status!='pending' OR (device_id IS NULL AND expires_at IS NOT NULL))
);
INSERT INTO `__new_connections`(`id`, `agent_id`, `device_id`, `status`, `ended_reason`, `created_at`, `approved_at`, `ended_at`, `expires_at`, `requested_expires_at`, `setup_key_hash`, `pairing_code_hash`, `pairing_inspected_at`, `pairing_used_at`, `requested_permissions`, `permissions`, `file_mode`, `mcp_servers`, `extension_requested_at`, `extension_requested_by_account`, `extension_last_requested_at`) SELECT `id`, `agent_id`, `device_id`, `status`, `ended_reason`, `created_at`, `approved_at`, `ended_at`, `expires_at`, `requested_expires_at`, `setup_key_hash`, `pairing_code_hash`, `pairing_inspected_at`, `pairing_used_at`, `requested_permissions`, `permissions`, `file_mode`, `mcp_servers`, `extension_requested_at`, `extension_requested_by_account`, `extension_last_requested_at` FROM `connections`;
DROP TABLE `connections`;
ALTER TABLE `__new_connections` RENAME TO `connections`;
CREATE INDEX `connections_expiry` ON `connections` (`status`,`expires_at`);
CREATE INDEX `connections_device_status` ON `connections` (`device_id`,`status`);
CREATE INDEX `connections_agent_status` ON `connections` (`agent_id`,`status`);
CREATE UNIQUE INDEX `connections_active_computer` ON `connections` (`agent_id`,`device_id`) WHERE status='active';
CREATE TRIGGER connections_created AFTER INSERT ON connections BEGIN
  UPDATE agents SET idle_since=NULL,
    connections_today=CASE WHEN connection_day=CAST(NEW.created_at/86400000 AS INTEGER) THEN connections_today+1 ELSE 1 END,
    connection_day=CAST(NEW.created_at/86400000 AS INTEGER)
  WHERE id=NEW.agent_id;
END;
CREATE TRIGGER connections_idle AFTER UPDATE OF status,expires_at ON connections BEGIN
  UPDATE agents SET idle_since=CASE
    WHEN EXISTS(SELECT 1 FROM connections c WHERE c.agent_id=NEW.agent_id AND c.status IN ('pending','active') AND (c.expires_at IS NULL OR c.expires_at>unixepoch('subsec')*1000)) THEN NULL
    ELSE (SELECT MAX(CASE WHEN c.status='ended' THEN MIN(c.ended_at,COALESCE(c.expires_at,c.ended_at)) ELSE c.expires_at END) FROM connections c WHERE c.agent_id=NEW.agent_id)
    END WHERE id=NEW.agent_id AND kind='anonymous_oauth';
END;
INSERT INTO connection_folders SELECT * FROM _0029_connection_folders;
DROP TABLE _0029_connection_folders;
