-- D1 keeps foreign keys enabled during migrations. Delete retired identities,
-- then copy the surviving child rows before the old parent cascades its deletes.
DROP TABLE agent_tokens;
DELETE FROM agents WHERE kind = 'anonymous_static';
DELETE FROM connection_request_limits WHERE key LIKE 'static:%';

CREATE TABLE _0032_connections AS SELECT * FROM connections;
CREATE TABLE _0032_connection_folders AS SELECT * FROM connection_folders;
CREATE TABLE _0032_offline_jobs AS SELECT * FROM offline_jobs;
CREATE TABLE _0032_bulk_transfers AS SELECT * FROM bulk_transfers;
CREATE TABLE _0032_bulk_parts AS SELECT * FROM bulk_parts;
CREATE TABLE _0032_bulk_links AS SELECT * FROM bulk_links;
CREATE TABLE _0032_oauth_agents AS SELECT * FROM oauth_agents;

-- Restoring connections must leave existing admission counters and idle times intact.
DROP TRIGGER connections_created;
DROP TRIGGER connections_idle;

CREATE TABLE `__new_agents` (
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
	CONSTRAINT "agents_check_0" CHECK(kind IN ('account','anonymous_oauth')),
	CONSTRAINT "agents_check_1" CHECK((kind='account' AND account_id IS NOT NULL) OR (kind!='account' AND account_id IS NULL))
);

INSERT INTO `__new_agents`(`id`, `account_id`, `kind`, `name`, `source`, `client_name`, `last_seen_at`, `created_at`, `expires_at`, `idle_since`, `revoked_at`, `claim_hash`, `claim_expires_at`, `connection_day`, `connections_today`) SELECT `id`, `account_id`, `kind`, `name`, `source`, `client_name`, `last_seen_at`, `created_at`, `expires_at`, `idle_since`, `revoked_at`, `claim_hash`, `claim_expires_at`, `connection_day`, `connections_today` FROM `agents`;
DROP TABLE `agents`;
ALTER TABLE `__new_agents` RENAME TO `agents`;
CREATE UNIQUE INDEX `agents_claim_hash` ON `agents` (`claim_hash`) WHERE claim_hash IS NOT NULL;
CREATE INDEX `agents_account` ON `agents` (`account_id`);

INSERT INTO connections SELECT * FROM _0032_connections;
INSERT INTO connection_folders SELECT * FROM _0032_connection_folders;
INSERT INTO offline_jobs SELECT * FROM _0032_offline_jobs;
INSERT INTO bulk_transfers SELECT * FROM _0032_bulk_transfers;
INSERT INTO bulk_parts SELECT * FROM _0032_bulk_parts;
INSERT INTO bulk_links SELECT * FROM _0032_bulk_links;
INSERT INTO oauth_agents SELECT * FROM _0032_oauth_agents;

DROP TABLE _0032_connections;
DROP TABLE _0032_connection_folders;
DROP TABLE _0032_offline_jobs;
DROP TABLE _0032_bulk_transfers;
DROP TABLE _0032_bulk_parts;
DROP TABLE _0032_bulk_links;
DROP TABLE _0032_oauth_agents;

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
