-- Stage without foreign keys before rebuilding parents, so cascades cannot discard saved rows.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE _0027_agents AS SELECT old.* FROM agents old;
CREATE TABLE _0027_agent_tokens AS SELECT old.*, a.id AS new_agent_id FROM agent_tokens old JOIN agents a ON a.user_id=old.user_id;
CREATE TABLE _0027_bulk_transfers AS SELECT old.*, a.id AS new_agent_id FROM bulk_transfers old JOIN users u ON u.app_id=old.app_id AND u.external_id=old.user_id JOIN agents a ON a.user_id=u.id;
CREATE TABLE _0027_connections AS SELECT old.*, a.id AS new_agent_id FROM connections old JOIN agents a ON a.user_id=old.user_id;
CREATE TABLE _0027_mcp_oauth_account_clients AS SELECT old.*, a.id AS new_agent_id FROM mcp_oauth_account_clients old JOIN agents a ON a.user_id=old.user_id;
CREATE TABLE _0027_mcp_oauth_requests AS SELECT old.* FROM mcp_oauth_requests old WHERE (token_id IS NULL OR token_id IN (SELECT id FROM _0027_agent_tokens)) AND (connection_id IS NULL OR connection_id IN (SELECT id FROM mcp_oauth_connections WHERE anchor_token_id IN (SELECT id FROM _0027_agent_tokens)));
CREATE TABLE _0027_mcp_oauth_tokens AS SELECT old.* FROM mcp_oauth_tokens old WHERE token_id IN (SELECT id FROM _0027_agent_tokens) AND (connection_id IS NULL OR connection_id IN (SELECT id FROM mcp_oauth_connections WHERE anchor_token_id IN (SELECT id FROM _0027_agent_tokens)));
CREATE TABLE _0027_offline_jobs AS SELECT old.*, a.id AS new_agent_id FROM offline_jobs old JOIN users u ON u.app_id=old.app_id AND u.external_id=old.user_id JOIN agents a ON a.user_id=u.id;
CREATE TABLE _0027_mcp_oauth_connections AS SELECT old.* FROM mcp_oauth_connections old WHERE anchor_token_id IN (SELECT id FROM _0027_agent_tokens);
CREATE TABLE _0027_mcp_oauth_refresh_tokens AS SELECT old.* FROM mcp_oauth_refresh_tokens old WHERE connection_id IN (SELECT id FROM _0027_mcp_oauth_connections);
CREATE TABLE _0027_bulk_parts AS SELECT old.* FROM bulk_parts old WHERE transfer_id IN (SELECT id FROM _0027_bulk_transfers);
CREATE TABLE _0027_bulk_links AS SELECT old.* FROM bulk_links old WHERE transfer_id IN (SELECT id FROM _0027_bulk_transfers);

CREATE TABLE _0027_connection_folders AS SELECT old.* FROM connection_folders old WHERE connection_id IN (SELECT id FROM _0027_connections);
DROP TRIGGER connections_created;
DROP TRIGGER connections_idle;
DELETE FROM agents;
DELETE FROM agent_tokens;
DELETE FROM bulk_transfers;
DELETE FROM connection_folders;
DELETE FROM connections;
DELETE FROM mcp_oauth_account_clients;
DELETE FROM mcp_oauth_requests;
DELETE FROM mcp_oauth_tokens;
DELETE FROM offline_jobs;
DELETE FROM mcp_oauth_connections;
DELETE FROM mcp_oauth_refresh_tokens;
DELETE FROM bulk_parts;
DELETE FROM bulk_links;
DELETE FROM users;
DELETE FROM apps;
DELETE FROM organizations;
DROP TABLE agents;
DROP TABLE agent_tokens;
DROP TABLE bulk_transfers;
DROP TABLE connection_folders;
DROP TABLE connections;
DROP TABLE mcp_oauth_account_clients;
DROP TABLE mcp_oauth_requests;
DROP TABLE mcp_oauth_tokens;
DROP TABLE offline_jobs;
DROP TABLE mcp_oauth_connections;
DROP TABLE mcp_oauth_refresh_tokens;
DROP TABLE bulk_parts;
DROP TABLE bulk_links;
DROP TABLE users;
DROP TABLE apps;
DROP TABLE organizations;
CREATE TABLE `agents` (
	`id` text PRIMARY KEY,
	`account_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`source` text DEFAULT 'connection' NOT NULL,
	`client_name` text,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`expires_at` integer,
	`idle_since` integer,
	`revoked_at` integer,
	`claim_hash` text,
	`claim_expires_at` integer,
	`connection_day` integer,
	`connections_today` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `agents_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`),
	CONSTRAINT "agents_check_0" CHECK(kind IN ('account','anonymous_oauth','anonymous_static')),
	CONSTRAINT "agents_check_1" CHECK((kind='account' AND account_id IS NOT NULL) OR (kind!='account' AND account_id IS NULL))
);
CREATE TABLE `agent_tokens` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL UNIQUE,
	`agent_id` text NOT NULL,
	`device_id` text,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`oauth_connection_id` text,
	CONSTRAINT `fk_agent_tokens_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `agent_tokens_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `fk_agent_tokens_oauth_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`oauth_connection_id`) REFERENCES `mcp_oauth_connections`(`id`) ON DELETE CASCADE
);
CREATE TABLE `bulk_transfers` (
	`id` text PRIMARY KEY,
	`agent_id` text NOT NULL,
	`device_id` text NOT NULL,
	`credential_hash` text NOT NULL,
	`direction` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`object_key` text NOT NULL UNIQUE,
	`upload_id` text,
	`capability_hash` text NOT NULL,
	`size` integer,
	`error` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`policy_hash` text,
	CONSTRAINT `fk_bulk_transfers_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `bulk_transfers_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT "bulk_transfers_check_0" CHECK(direction IN ('export', 'upload'))
);
CREATE TABLE `connection_folders` (
	`connection_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`mode` text NOT NULL,
	CONSTRAINT `connection_folders_connection_id_folder_id_pk` PRIMARY KEY(`connection_id`, `folder_id`),
	CONSTRAINT `fk_connection_folders_connection_id_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON DELETE CASCADE,
	CONSTRAINT `connection_folders_folder_id_device_folders_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `device_folders`(`id`),
	CONSTRAINT "connection_folders_check_0" CHECK(mode IN ('allow','block'))
);
CREATE TABLE `connections` (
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
	`requested_operations` text NOT NULL,
	`operations` text NOT NULL,
	`file_mode` text DEFAULT 'all' NOT NULL,
	`shell_mode` text DEFAULT 'sandboxed' NOT NULL,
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
	CONSTRAINT "connections_check_3" CHECK(shell_mode IN ('sandboxed','full')),
	CONSTRAINT "connections_check_4" CHECK(status!='active' OR (device_id IS NOT NULL AND approved_at IS NOT NULL)),
	CONSTRAINT "connections_check_5" CHECK((status='ended' AND ended_reason IS NOT NULL AND ended_at IS NOT NULL) OR
        (status!='ended' AND ended_reason IS NULL AND ended_at IS NULL)),
	CONSTRAINT "connections_check_6" CHECK(status!='pending' OR (device_id IS NULL AND expires_at IS NOT NULL))
);
CREATE TABLE `mcp_oauth_account_clients` (
	`account_id` text NOT NULL,
	`client_id` text NOT NULL,
	`agent_id` text NOT NULL,
	CONSTRAINT `mcp_oauth_account_clients_account_id_client_id_pk` PRIMARY KEY(`account_id`, `client_id`),
	CONSTRAINT `mcp_oauth_account_clients_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`),
	CONSTRAINT `fk_mcp_oauth_account_clients_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE
);
CREATE TABLE `mcp_oauth_requests` (
	`id_hash` text PRIMARY KEY,
	`client_id` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`state` text NOT NULL,
	`challenge` text NOT NULL,
	`resource` text NOT NULL,
	`expires_at` integer NOT NULL,
	`token_id` text,
	`code_hash` text UNIQUE,
	`client_name` text DEFAULT 'MCP client' NOT NULL,
	`connection_id` text,
	CONSTRAINT `fk_mcp_oauth_requests_token_id_agent_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_mcp_oauth_requests_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`) ON DELETE CASCADE
);
CREATE TABLE `mcp_oauth_tokens` (
	`token_hash` text PRIMARY KEY,
	`token_id` text NOT NULL,
	`resource` text NOT NULL,
	`expires_at` integer NOT NULL,
	`connection_id` text,
	CONSTRAINT `mcp_oauth_tokens_token_id_agent_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_mcp_oauth_tokens_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`) ON DELETE CASCADE
);
CREATE TABLE `offline_jobs` (
	`id` text PRIMARY KEY,
	`agent_id` text NOT NULL,
	`device_id` text NOT NULL,
	`credential_hash` text NOT NULL,
	`credential_access_hash` text NOT NULL,
	`credential_resource` text,
	`credential_connection_id` text,
	`credential_expires_at` integer NOT NULL,
	`grant_id` text NOT NULL,
	`grant_expires_at` integer,
	`operation` text NOT NULL,
	`args` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`submitted_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`dispatched_at` integer,
	`retain_until` integer NOT NULL,
	`reply` text,
	`error` text,
	`origin` text,
	`updated_at` integer,
	CONSTRAINT `fk_offline_jobs_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE
);
CREATE TABLE `mcp_oauth_connections` (
	`id` text PRIMARY KEY,
	`anchor_token_id` text NOT NULL UNIQUE,
	`client_id` text NOT NULL,
	`resource` text NOT NULL,
	`expires_at` integer,
	`revoked_at` integer,
	CONSTRAINT `fk_mcp_oauth_connections_anchor_token_id_agent_tokens_id_fk` FOREIGN KEY (`anchor_token_id`) REFERENCES `agent_tokens`(`id`) ON DELETE CASCADE
);
CREATE TABLE `mcp_oauth_refresh_tokens` (
	`token_hash` text PRIMARY KEY,
	`connection_id` text NOT NULL,
	`used_at` integer,
	CONSTRAINT `fk_mcp_oauth_refresh_tokens_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`) ON DELETE CASCADE
);
CREATE TABLE `bulk_parts` (
	`transfer_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	`bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	CONSTRAINT `bulk_parts_pk` PRIMARY KEY(`transfer_id`, `part_number`),
	CONSTRAINT `fk_bulk_parts_transfer_id_bulk_transfers_id_fk` FOREIGN KEY (`transfer_id`) REFERENCES `bulk_transfers`(`id`) ON DELETE CASCADE
);
CREATE TABLE `bulk_links` (
	`token_hash` text PRIMARY KEY,
	`transfer_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_bulk_links_transfer_id_bulk_transfers_id_fk` FOREIGN KEY (`transfer_id`) REFERENCES `bulk_transfers`(`id`) ON DELETE CASCADE
);
INSERT INTO agents ("id","account_id","kind","name","source","client_name","last_seen_at","created_at","expires_at","idle_since","revoked_at","claim_hash","claim_expires_at","connection_day","connections_today") SELECT "id","account_id","kind","name","source","client_name","last_seen_at",created_at_ms,"expires_at","idle_since","revoked_at","claim_hash","claim_expires_at","connection_day","connections_today" FROM _0027_agents;
INSERT INTO agent_tokens ("id","token_hash","agent_id","device_id","expires_at","revoked_at","created_at","oauth_connection_id") SELECT "id","token_hash",new_agent_id,"device_id","expires_at","revoked_at","created_at","oauth_connection_id" FROM _0027_agent_tokens;
INSERT INTO bulk_transfers ("id","agent_id","device_id","credential_hash","direction","status","object_key","upload_id","capability_hash","size","error","expires_at","created_at","policy_hash") SELECT "id",new_agent_id,"device_id","credential_hash","direction","status","object_key","upload_id","capability_hash","size","error","expires_at","created_at","policy_hash" FROM _0027_bulk_transfers;
INSERT INTO connection_folders ("connection_id","folder_id","mode") SELECT "connection_id","folder_id","mode" FROM _0027_connection_folders;
INSERT INTO connections ("id","agent_id","device_id","status","ended_reason","created_at","approved_at","ended_at","expires_at","requested_expires_at","setup_key_hash","pairing_code_hash","pairing_inspected_at","pairing_used_at","requested_operations","operations","file_mode","shell_mode","mcp_servers","extension_requested_at","extension_requested_by_account","extension_last_requested_at") SELECT "id",new_agent_id,"device_id","status","ended_reason",created_at_ms,"approved_at","ended_at","expires_at","requested_expires_at","setup_key_hash","pairing_code_hash","pairing_inspected_at","pairing_used_at","requested_operations","operations","file_mode","shell_mode","mcp_servers","extension_requested_at","extension_requested_by_account","extension_last_requested_at" FROM _0027_connections;
INSERT INTO mcp_oauth_account_clients ("account_id","client_id","agent_id") SELECT "account_id","client_id",new_agent_id FROM _0027_mcp_oauth_account_clients;
INSERT INTO mcp_oauth_requests ("id_hash","client_id","redirect_uri","state","challenge","resource","expires_at","token_id","code_hash","client_name","connection_id") SELECT "id_hash","client_id","redirect_uri","state","challenge","resource","expires_at","token_id","code_hash","client_name","connection_id" FROM _0027_mcp_oauth_requests;
INSERT INTO mcp_oauth_tokens ("token_hash","token_id","resource","expires_at","connection_id") SELECT "token_hash","token_id","resource","expires_at","connection_id" FROM _0027_mcp_oauth_tokens;
INSERT INTO offline_jobs ("id","agent_id","device_id","credential_hash","credential_access_hash","credential_resource","credential_connection_id","credential_expires_at","grant_id","grant_expires_at","operation","args","status","submitted_at","expires_at","dispatched_at","retain_until","reply","error","origin","updated_at") SELECT "id",new_agent_id,"device_id","credential_hash","credential_access_hash","credential_resource","credential_connection_id","credential_expires_at","grant_id","grant_expires_at","operation","args","status","submitted_at","expires_at","dispatched_at","retain_until","reply","error","origin","updated_at" FROM _0027_offline_jobs;
INSERT INTO mcp_oauth_connections ("id","anchor_token_id","client_id","resource","expires_at","revoked_at") SELECT "id","anchor_token_id","client_id","resource","expires_at","revoked_at" FROM _0027_mcp_oauth_connections;
INSERT INTO mcp_oauth_refresh_tokens ("token_hash","connection_id","used_at") SELECT "token_hash","connection_id","used_at" FROM _0027_mcp_oauth_refresh_tokens;
INSERT INTO bulk_parts ("transfer_id","part_number","etag","bytes","sha256") SELECT "transfer_id","part_number","etag","bytes","sha256" FROM _0027_bulk_parts;
INSERT INTO bulk_links ("token_hash","transfer_id","expires_at") SELECT "token_hash","transfer_id","expires_at" FROM _0027_bulk_links;
CREATE UNIQUE INDEX `agents_claim_hash` ON `agents` (`claim_hash`) WHERE claim_hash IS NOT NULL;
CREATE INDEX `agents_account` ON `agents` (`account_id`);
CREATE INDEX `agent_tokens_agent` ON `agent_tokens` (`agent_id`);
CREATE INDEX `bulk_transfers_expiry` ON `bulk_transfers` (`expires_at`);
CREATE INDEX `connections_expiry` ON `connections` (`status`,`expires_at`);
CREATE INDEX `connections_device_status` ON `connections` (`device_id`,`status`);
CREATE INDEX `connections_agent_status` ON `connections` (`agent_id`,`status`);
CREATE UNIQUE INDEX `connections_active_computer` ON `connections` (`agent_id`,`device_id`) WHERE status='active';
CREATE INDEX `mcp_oauth_requests_expiry` ON `mcp_oauth_requests` (`expires_at`);
CREATE INDEX `mcp_oauth_tokens_expiry` ON `mcp_oauth_tokens` (`expires_at`);
CREATE INDEX `offline_jobs_retention` ON `offline_jobs` (`retain_until`);
CREATE INDEX `offline_jobs_device_status` ON `offline_jobs` (`device_id`,`status`,`submitted_at`);
CREATE INDEX `mcp_oauth_refresh_connection` ON `mcp_oauth_refresh_tokens` (`connection_id`);
CREATE INDEX `bulk_links_expiry` ON `bulk_links` (`expires_at`);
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
DROP TABLE _0027_agents;
DROP TABLE _0027_agent_tokens;
DROP TABLE _0027_bulk_transfers;
DROP TABLE _0027_connection_folders;
DROP TABLE _0027_connections;
DROP TABLE _0027_mcp_oauth_account_clients;
DROP TABLE _0027_mcp_oauth_requests;
DROP TABLE _0027_mcp_oauth_tokens;
DROP TABLE _0027_offline_jobs;
DROP TABLE _0027_mcp_oauth_connections;
DROP TABLE _0027_mcp_oauth_refresh_tokens;
DROP TABLE _0027_bulk_parts;
DROP TABLE _0027_bulk_links;

-- Historical removals had no timestamp; record the migration time.
ALTER TABLE devices ADD COLUMN removed_at INTEGER;
UPDATE devices SET removed_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE paused=1;
ALTER TABLE devices DROP COLUMN paused;
