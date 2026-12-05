-- Rebuild in one D1 batch. Staging tables have no FKs, so parent drops cannot cascade into saved rows.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE _0025_assert (valid INTEGER NOT NULL CHECK(valid = 1));
CREATE TABLE _0025_agent_tokens AS SELECT "id", "token_hash", "app_id", "user_id", "device_id", "operations", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "revoked_at" IS NULL THEN NULL WHEN typeof("revoked_at") = 'integer' THEN "revoked_at" ELSE CAST(ROUND(unixepoch("revoked_at", 'subsec') * 1000) AS INTEGER) END AS "revoked_at", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at", "oauth_connection_id" FROM "agent_tokens";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agent_tokens" old JOIN _0025_agent_tokens saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agent_tokens" old JOIN _0025_agent_tokens saved ON old."id" IS saved."id" WHERE old."revoked_at" IS NOT NULL AND saved."revoked_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agent_tokens" old JOIN _0025_agent_tokens saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_agents AS SELECT "id", "user_id", "account_id", "kind", "name", "source", "client_name", CASE WHEN "last_seen_at" IS NULL THEN NULL WHEN typeof("last_seen_at") = 'integer' THEN "last_seen_at" ELSE CAST(ROUND(unixepoch("last_seen_at", 'subsec') * 1000) AS INTEGER) END AS "last_seen_at", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at", CASE WHEN "created_at_ms" IS NULL THEN NULL WHEN typeof("created_at_ms") = 'integer' THEN "created_at_ms" ELSE CAST(ROUND(unixepoch("created_at_ms", 'subsec') * 1000) AS INTEGER) END AS "created_at_ms", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "idle_since" IS NULL THEN NULL WHEN typeof("idle_since") = 'integer' THEN "idle_since" ELSE CAST(ROUND(unixepoch("idle_since", 'subsec') * 1000) AS INTEGER) END AS "idle_since", CASE WHEN "revoked_at" IS NULL THEN NULL WHEN typeof("revoked_at") = 'integer' THEN "revoked_at" ELSE CAST(ROUND(unixepoch("revoked_at", 'subsec') * 1000) AS INTEGER) END AS "revoked_at", "claim_hash", CASE WHEN "claim_expires_at" IS NULL THEN NULL WHEN typeof("claim_expires_at") = 'integer' THEN "claim_expires_at" ELSE CAST(ROUND(unixepoch("claim_expires_at", 'subsec') * 1000) AS INTEGER) END AS "claim_expires_at", "connection_day", "connections_today" FROM "agents";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."last_seen_at" IS NOT NULL AND saved."last_seen_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."created_at_ms" IS NOT NULL AND saved."created_at_ms" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."idle_since" IS NOT NULL AND saved."idle_since" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."revoked_at" IS NOT NULL AND saved."revoked_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" old JOIN _0025_agents saved ON old."id" IS saved."id" WHERE old."claim_expires_at" IS NOT NULL AND saved."claim_expires_at" IS NULL;
CREATE TABLE _0025_apps AS SELECT "id", "organization_id", "name", "token_hash", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at" FROM "apps";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "apps" old JOIN _0025_apps saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_auth_account AS SELECT "id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "idToken", CASE WHEN "accessTokenExpiresAt" IS NULL THEN NULL WHEN typeof("accessTokenExpiresAt") = 'integer' THEN "accessTokenExpiresAt" ELSE CAST(ROUND(unixepoch("accessTokenExpiresAt", 'subsec') * 1000) AS INTEGER) END AS "accessTokenExpiresAt", CASE WHEN "refreshTokenExpiresAt" IS NULL THEN NULL WHEN typeof("refreshTokenExpiresAt") = 'integer' THEN "refreshTokenExpiresAt" ELSE CAST(ROUND(unixepoch("refreshTokenExpiresAt", 'subsec') * 1000) AS INTEGER) END AS "refreshTokenExpiresAt", "scope", "password", CASE WHEN "createdAt" IS NULL THEN NULL WHEN typeof("createdAt") = 'integer' THEN "createdAt" ELSE CAST(ROUND(unixepoch("createdAt", 'subsec') * 1000) AS INTEGER) END AS "createdAt", CASE WHEN "updatedAt" IS NULL THEN NULL WHEN typeof("updatedAt") = 'integer' THEN "updatedAt" ELSE CAST(ROUND(unixepoch("updatedAt", 'subsec') * 1000) AS INTEGER) END AS "updatedAt" FROM "auth_account";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_account" old JOIN _0025_auth_account saved ON old."id" IS saved."id" WHERE old."accessTokenExpiresAt" IS NOT NULL AND saved."accessTokenExpiresAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_account" old JOIN _0025_auth_account saved ON old."id" IS saved."id" WHERE old."refreshTokenExpiresAt" IS NOT NULL AND saved."refreshTokenExpiresAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_account" old JOIN _0025_auth_account saved ON old."id" IS saved."id" WHERE old."createdAt" IS NOT NULL AND saved."createdAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_account" old JOIN _0025_auth_account saved ON old."id" IS saved."id" WHERE old."updatedAt" IS NOT NULL AND saved."updatedAt" IS NULL;
CREATE TABLE _0025_auth_rate_limit AS SELECT "id", "key", "count", "lastRequest" FROM "auth_rate_limit";
CREATE TABLE _0025_auth_session AS SELECT "id", CASE WHEN "expiresAt" IS NULL THEN NULL WHEN typeof("expiresAt") = 'integer' THEN "expiresAt" ELSE CAST(ROUND(unixepoch("expiresAt", 'subsec') * 1000) AS INTEGER) END AS "expiresAt", "token", CASE WHEN "createdAt" IS NULL THEN NULL WHEN typeof("createdAt") = 'integer' THEN "createdAt" ELSE CAST(ROUND(unixepoch("createdAt", 'subsec') * 1000) AS INTEGER) END AS "createdAt", CASE WHEN "updatedAt" IS NULL THEN NULL WHEN typeof("updatedAt") = 'integer' THEN "updatedAt" ELSE CAST(ROUND(unixepoch("updatedAt", 'subsec') * 1000) AS INTEGER) END AS "updatedAt", "ipAddress", "userAgent", "userId" FROM "auth_session";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_session" old JOIN _0025_auth_session saved ON old."id" IS saved."id" WHERE old."expiresAt" IS NOT NULL AND saved."expiresAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_session" old JOIN _0025_auth_session saved ON old."id" IS saved."id" WHERE old."createdAt" IS NOT NULL AND saved."createdAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_session" old JOIN _0025_auth_session saved ON old."id" IS saved."id" WHERE old."updatedAt" IS NOT NULL AND saved."updatedAt" IS NULL;
CREATE TABLE _0025_auth_user AS SELECT "id", "name", "email", "emailVerified", "image", CASE WHEN "createdAt" IS NULL THEN NULL WHEN typeof("createdAt") = 'integer' THEN "createdAt" ELSE CAST(ROUND(unixepoch("createdAt", 'subsec') * 1000) AS INTEGER) END AS "createdAt", CASE WHEN "updatedAt" IS NULL THEN NULL WHEN typeof("updatedAt") = 'integer' THEN "updatedAt" ELSE CAST(ROUND(unixepoch("updatedAt", 'subsec') * 1000) AS INTEGER) END AS "updatedAt" FROM "auth_user";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_user" old JOIN _0025_auth_user saved ON old."id" IS saved."id" WHERE old."createdAt" IS NOT NULL AND saved."createdAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_user" old JOIN _0025_auth_user saved ON old."id" IS saved."id" WHERE old."updatedAt" IS NOT NULL AND saved."updatedAt" IS NULL;
CREATE TABLE _0025_auth_verification AS SELECT "id", "identifier", "value", CASE WHEN "expiresAt" IS NULL THEN NULL WHEN typeof("expiresAt") = 'integer' THEN "expiresAt" ELSE CAST(ROUND(unixepoch("expiresAt", 'subsec') * 1000) AS INTEGER) END AS "expiresAt", CASE WHEN "createdAt" IS NULL THEN NULL WHEN typeof("createdAt") = 'integer' THEN "createdAt" ELSE CAST(ROUND(unixepoch("createdAt", 'subsec') * 1000) AS INTEGER) END AS "createdAt", CASE WHEN "updatedAt" IS NULL THEN NULL WHEN typeof("updatedAt") = 'integer' THEN "updatedAt" ELSE CAST(ROUND(unixepoch("updatedAt", 'subsec') * 1000) AS INTEGER) END AS "updatedAt" FROM "auth_verification";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_verification" old JOIN _0025_auth_verification saved ON old."id" IS saved."id" WHERE old."expiresAt" IS NOT NULL AND saved."expiresAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_verification" old JOIN _0025_auth_verification saved ON old."id" IS saved."id" WHERE old."createdAt" IS NOT NULL AND saved."createdAt" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_verification" old JOIN _0025_auth_verification saved ON old."id" IS saved."id" WHERE old."updatedAt" IS NOT NULL AND saved."updatedAt" IS NULL;
CREATE TABLE _0025_bulk_links AS SELECT "token_hash", "transfer_id", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at" FROM "bulk_links";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "bulk_links" old JOIN _0025_bulk_links saved ON old."token_hash" IS saved."token_hash" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
CREATE TABLE _0025_bulk_parts AS SELECT "transfer_id", "part_number", "etag", "bytes", "sha256" FROM "bulk_parts";
CREATE TABLE _0025_bulk_transfers AS SELECT "id", "app_id", "user_id", "device_id", "credential_hash", "direction", "status", "object_key", "upload_id", "capability_hash", "size", "error", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at", "policy_hash" FROM "bulk_transfers";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "bulk_transfers" old JOIN _0025_bulk_transfers saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "bulk_transfers" old JOIN _0025_bulk_transfers saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_connection_folders AS SELECT "connection_id", "folder_id", "mode" FROM "connection_folders";
CREATE TABLE _0025_connection_request_limits AS SELECT "key", "count", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at" FROM "connection_request_limits";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connection_request_limits" old JOIN _0025_connection_request_limits saved ON old."key" IS saved."key" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
CREATE TABLE _0025_connections AS SELECT "id", "app_id", "user_id", "device_id", "status", "ended_reason", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at", CASE WHEN "created_at_ms" IS NULL THEN NULL WHEN typeof("created_at_ms") = 'integer' THEN "created_at_ms" ELSE CAST(ROUND(unixepoch("created_at_ms", 'subsec') * 1000) AS INTEGER) END AS "created_at_ms", CASE WHEN "approved_at" IS NULL THEN NULL WHEN typeof("approved_at") = 'integer' THEN "approved_at" ELSE CAST(ROUND(unixepoch("approved_at", 'subsec') * 1000) AS INTEGER) END AS "approved_at", CASE WHEN "ended_at" IS NULL THEN NULL WHEN typeof("ended_at") = 'integer' THEN "ended_at" ELSE CAST(ROUND(unixepoch("ended_at", 'subsec') * 1000) AS INTEGER) END AS "ended_at", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "requested_expires_at" IS NULL THEN NULL WHEN typeof("requested_expires_at") = 'integer' THEN "requested_expires_at" ELSE CAST(ROUND(unixepoch("requested_expires_at", 'subsec') * 1000) AS INTEGER) END AS "requested_expires_at", "setup_key_hash", "pairing_code_hash", CASE WHEN "pairing_inspected_at" IS NULL THEN NULL WHEN typeof("pairing_inspected_at") = 'integer' THEN "pairing_inspected_at" ELSE CAST(ROUND(unixepoch("pairing_inspected_at", 'subsec') * 1000) AS INTEGER) END AS "pairing_inspected_at", CASE WHEN "pairing_used_at" IS NULL THEN NULL WHEN typeof("pairing_used_at") = 'integer' THEN "pairing_used_at" ELSE CAST(ROUND(unixepoch("pairing_used_at", 'subsec') * 1000) AS INTEGER) END AS "pairing_used_at", "requested_operations", "operations", "file_mode", "shell_mode", "mcp_servers", "scope", CASE WHEN "extension_requested_at" IS NULL THEN NULL WHEN typeof("extension_requested_at") = 'integer' THEN "extension_requested_at" ELSE CAST(ROUND(unixepoch("extension_requested_at", 'subsec') * 1000) AS INTEGER) END AS "extension_requested_at", "extension_requested_by_account", CASE WHEN "extension_last_requested_at" IS NULL THEN NULL WHEN typeof("extension_last_requested_at") = 'integer' THEN "extension_last_requested_at" ELSE CAST(ROUND(unixepoch("extension_last_requested_at", 'subsec') * 1000) AS INTEGER) END AS "extension_last_requested_at" FROM "connections";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."created_at_ms" IS NOT NULL AND saved."created_at_ms" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."approved_at" IS NOT NULL AND saved."approved_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."ended_at" IS NOT NULL AND saved."ended_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."requested_expires_at" IS NOT NULL AND saved."requested_expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."pairing_inspected_at" IS NOT NULL AND saved."pairing_inspected_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."pairing_used_at" IS NOT NULL AND saved."pairing_used_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."extension_requested_at" IS NOT NULL AND saved."extension_requested_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" old JOIN _0025_connections saved ON old."id" IS saved."id" WHERE old."extension_last_requested_at" IS NOT NULL AND saved."extension_last_requested_at" IS NULL;
CREATE TABLE _0025_device_accounts AS SELECT "device_id", "account_id", "operations", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at" FROM "device_accounts";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "device_accounts" old JOIN _0025_device_accounts saved ON old."device_id" IS saved."device_id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_device_enrollments AS SELECT "id", "account_id", "code_hash", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "used_at" IS NULL THEN NULL WHEN typeof("used_at") = 'integer' THEN "used_at" ELSE CAST(ROUND(unixepoch("used_at", 'subsec') * 1000) AS INTEGER) END AS "used_at", "device_id", "access_duration_seconds" FROM "device_enrollments";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "device_enrollments" old JOIN _0025_device_enrollments saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "device_enrollments" old JOIN _0025_device_enrollments saved ON old."id" IS saved."id" WHERE old."used_at" IS NOT NULL AND saved."used_at" IS NULL;
CREATE TABLE _0025_device_folders AS SELECT "id", "device_id", "name", "path" FROM "device_folders";
CREATE TABLE _0025_devices AS SELECT "id", "name", "token_hash", "paused", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at", CASE WHEN "last_seen_at" IS NULL THEN NULL WHEN typeof("last_seen_at") = 'integer' THEN "last_seen_at" ELSE CAST(ROUND(unixepoch("last_seen_at", 'subsec') * 1000) AS INTEGER) END AS "last_seen_at", "protocol" FROM "devices";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "devices" old JOIN _0025_devices saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "devices" old JOIN _0025_devices saved ON old."id" IS saved."id" WHERE old."last_seen_at" IS NOT NULL AND saved."last_seen_at" IS NULL;
CREATE TABLE _0025_mcp_oauth_account_clients AS SELECT "account_id", "client_id", "user_id" FROM "mcp_oauth_account_clients";
CREATE TABLE _0025_mcp_oauth_clients AS SELECT "id", "metadata", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at" FROM "mcp_oauth_clients";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_clients" old JOIN _0025_mcp_oauth_clients saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_mcp_oauth_connections AS SELECT "id", "anchor_token_id", "client_id", "resource", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "revoked_at" IS NULL THEN NULL WHEN typeof("revoked_at") = 'integer' THEN "revoked_at" ELSE CAST(ROUND(unixepoch("revoked_at", 'subsec') * 1000) AS INTEGER) END AS "revoked_at" FROM "mcp_oauth_connections";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_connections" old JOIN _0025_mcp_oauth_connections saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_connections" old JOIN _0025_mcp_oauth_connections saved ON old."id" IS saved."id" WHERE old."revoked_at" IS NOT NULL AND saved."revoked_at" IS NULL;
CREATE TABLE _0025_mcp_oauth_refresh_tokens AS SELECT "token_hash", "connection_id", CASE WHEN "used_at" IS NULL THEN NULL WHEN typeof("used_at") = 'integer' THEN "used_at" ELSE CAST(ROUND(unixepoch("used_at", 'subsec') * 1000) AS INTEGER) END AS "used_at" FROM "mcp_oauth_refresh_tokens";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_refresh_tokens" old JOIN _0025_mcp_oauth_refresh_tokens saved ON old."token_hash" IS saved."token_hash" WHERE old."used_at" IS NOT NULL AND saved."used_at" IS NULL;
CREATE TABLE _0025_mcp_oauth_requests AS SELECT "id_hash", "client_id", "redirect_uri", "state", "challenge", "resource", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", "token_id", "code_hash", "client_name", "connection_id" FROM "mcp_oauth_requests";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_requests" old JOIN _0025_mcp_oauth_requests saved ON old."id_hash" IS saved."id_hash" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
CREATE TABLE _0025_mcp_oauth_tokens AS SELECT "token_hash", "token_id", "resource", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", "connection_id" FROM "mcp_oauth_tokens";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_tokens" old JOIN _0025_mcp_oauth_tokens saved ON old."token_hash" IS saved."token_hash" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
CREATE TABLE _0025_offline_jobs AS SELECT "id", "app_id", "user_id", "device_id", "credential_hash", "credential_access_hash", "credential_resource", "credential_connection_id", CASE WHEN "credential_expires_at" IS NULL THEN NULL WHEN typeof("credential_expires_at") = 'integer' THEN "credential_expires_at" ELSE CAST(ROUND(unixepoch("credential_expires_at", 'subsec') * 1000) AS INTEGER) END AS "credential_expires_at", "grant_id", CASE WHEN "grant_expires_at" IS NULL THEN NULL WHEN typeof("grant_expires_at") = 'integer' THEN "grant_expires_at" ELSE CAST(ROUND(unixepoch("grant_expires_at", 'subsec') * 1000) AS INTEGER) END AS "grant_expires_at", "operation", "args", "status", CASE WHEN "submitted_at" IS NULL THEN NULL WHEN typeof("submitted_at") = 'integer' THEN "submitted_at" ELSE CAST(ROUND(unixepoch("submitted_at", 'subsec') * 1000) AS INTEGER) END AS "submitted_at", CASE WHEN "expires_at" IS NULL THEN NULL WHEN typeof("expires_at") = 'integer' THEN "expires_at" ELSE CAST(ROUND(unixepoch("expires_at", 'subsec') * 1000) AS INTEGER) END AS "expires_at", CASE WHEN "dispatched_at" IS NULL THEN NULL WHEN typeof("dispatched_at") = 'integer' THEN "dispatched_at" ELSE CAST(ROUND(unixepoch("dispatched_at", 'subsec') * 1000) AS INTEGER) END AS "dispatched_at", CASE WHEN "retain_until" IS NULL THEN NULL WHEN typeof("retain_until") = 'integer' THEN "retain_until" ELSE CAST(ROUND(unixepoch("retain_until", 'subsec') * 1000) AS INTEGER) END AS "retain_until", "reply", "error", "origin", CASE WHEN "updated_at" IS NULL THEN NULL WHEN typeof("updated_at") = 'integer' THEN "updated_at" ELSE CAST(ROUND(unixepoch("updated_at", 'subsec') * 1000) AS INTEGER) END AS "updated_at" FROM "offline_jobs";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."credential_expires_at" IS NOT NULL AND saved."credential_expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."grant_expires_at" IS NOT NULL AND saved."grant_expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."submitted_at" IS NOT NULL AND saved."submitted_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."expires_at" IS NOT NULL AND saved."expires_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."dispatched_at" IS NOT NULL AND saved."dispatched_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."retain_until" IS NOT NULL AND saved."retain_until" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" old JOIN _0025_offline_jobs saved ON old."id" IS saved."id" WHERE old."updated_at" IS NOT NULL AND saved."updated_at" IS NULL;
CREATE TABLE _0025_organizations AS SELECT "id", "name", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at" FROM "organizations";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "organizations" old JOIN _0025_organizations saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
CREATE TABLE _0025_users AS SELECT "id", "app_id", "external_id", CASE WHEN "created_at" IS NULL THEN NULL WHEN typeof("created_at") = 'integer' THEN "created_at" ELSE CAST(ROUND(unixepoch("created_at", 'subsec') * 1000) AS INTEGER) END AS "created_at" FROM "users";
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "users" old JOIN _0025_users saved ON old."id" IS saved."id" WHERE old."created_at" IS NOT NULL AND saved."created_at" IS NULL;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "device_accounts" WHERE "operations" IS NOT NULL AND NOT json_valid("operations");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "operations" IS NOT NULL AND NOT json_valid("operations");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "requested_operations" IS NOT NULL AND NOT json_valid("requested_operations");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "mcp_servers" IS NOT NULL AND NOT json_valid("mcp_servers");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "mcp_oauth_clients" WHERE "metadata" IS NOT NULL AND NOT json_valid("metadata");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" WHERE "args" IS NOT NULL AND NOT json_valid("args");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" WHERE "reply" IS NOT NULL AND NOT json_valid("reply");
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "devices" WHERE "paused" NOT IN (0,1);
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "auth_user" WHERE "emailVerified" NOT IN (0,1);
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "agent_tokens") = (SELECT count(*) FROM _0025_agent_tokens) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agent_tokens WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agent_tokens WHERE "revoked_at" IS NOT NULL AND typeof("revoked_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agent_tokens WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "agents") = (SELECT count(*) FROM _0025_agents) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "last_seen_at" IS NOT NULL AND typeof("last_seen_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "created_at_ms" IS NOT NULL AND typeof("created_at_ms") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "idle_since" IS NOT NULL AND typeof("idle_since") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "revoked_at" IS NOT NULL AND typeof("revoked_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_agents WHERE "claim_expires_at" IS NOT NULL AND typeof("claim_expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "apps") = (SELECT count(*) FROM _0025_apps) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_apps WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "auth_account") = (SELECT count(*) FROM _0025_auth_account) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_account WHERE "accessTokenExpiresAt" IS NOT NULL AND typeof("accessTokenExpiresAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_account WHERE "refreshTokenExpiresAt" IS NOT NULL AND typeof("refreshTokenExpiresAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_account WHERE "createdAt" IS NOT NULL AND typeof("createdAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_account WHERE "updatedAt" IS NOT NULL AND typeof("updatedAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "auth_rate_limit") = (SELECT count(*) FROM _0025_auth_rate_limit) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "auth_session") = (SELECT count(*) FROM _0025_auth_session) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_session WHERE "expiresAt" IS NOT NULL AND typeof("expiresAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_session WHERE "createdAt" IS NOT NULL AND typeof("createdAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_session WHERE "updatedAt" IS NOT NULL AND typeof("updatedAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "auth_user") = (SELECT count(*) FROM _0025_auth_user) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_user WHERE "createdAt" IS NOT NULL AND typeof("createdAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_user WHERE "updatedAt" IS NOT NULL AND typeof("updatedAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "auth_verification") = (SELECT count(*) FROM _0025_auth_verification) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_verification WHERE "expiresAt" IS NOT NULL AND typeof("expiresAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_verification WHERE "createdAt" IS NOT NULL AND typeof("createdAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_auth_verification WHERE "updatedAt" IS NOT NULL AND typeof("updatedAt") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "bulk_links") = (SELECT count(*) FROM _0025_bulk_links) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_bulk_links WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "bulk_parts") = (SELECT count(*) FROM _0025_bulk_parts) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "bulk_transfers") = (SELECT count(*) FROM _0025_bulk_transfers) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_bulk_transfers WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_bulk_transfers WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "connection_folders") = (SELECT count(*) FROM _0025_connection_folders) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "connection_request_limits") = (SELECT count(*) FROM _0025_connection_request_limits) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connection_request_limits WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "connections") = (SELECT count(*) FROM _0025_connections) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "created_at_ms" IS NOT NULL AND typeof("created_at_ms") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "approved_at" IS NOT NULL AND typeof("approved_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "ended_at" IS NOT NULL AND typeof("ended_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "requested_expires_at" IS NOT NULL AND typeof("requested_expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "pairing_inspected_at" IS NOT NULL AND typeof("pairing_inspected_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "pairing_used_at" IS NOT NULL AND typeof("pairing_used_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "extension_requested_at" IS NOT NULL AND typeof("extension_requested_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_connections WHERE "extension_last_requested_at" IS NOT NULL AND typeof("extension_last_requested_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "device_accounts") = (SELECT count(*) FROM _0025_device_accounts) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_device_accounts WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "device_enrollments") = (SELECT count(*) FROM _0025_device_enrollments) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_device_enrollments WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_device_enrollments WHERE "used_at" IS NOT NULL AND typeof("used_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "device_folders") = (SELECT count(*) FROM _0025_device_folders) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "devices") = (SELECT count(*) FROM _0025_devices) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_devices WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_devices WHERE "last_seen_at" IS NOT NULL AND typeof("last_seen_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_account_clients") = (SELECT count(*) FROM _0025_mcp_oauth_account_clients) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_clients") = (SELECT count(*) FROM _0025_mcp_oauth_clients) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_clients WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_connections") = (SELECT count(*) FROM _0025_mcp_oauth_connections) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_connections WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_connections WHERE "revoked_at" IS NOT NULL AND typeof("revoked_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_refresh_tokens") = (SELECT count(*) FROM _0025_mcp_oauth_refresh_tokens) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_refresh_tokens WHERE "used_at" IS NOT NULL AND typeof("used_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_requests") = (SELECT count(*) FROM _0025_mcp_oauth_requests) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_requests WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "mcp_oauth_tokens") = (SELECT count(*) FROM _0025_mcp_oauth_tokens) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_mcp_oauth_tokens WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "offline_jobs") = (SELECT count(*) FROM _0025_offline_jobs) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "credential_expires_at" IS NOT NULL AND typeof("credential_expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "grant_expires_at" IS NOT NULL AND typeof("grant_expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "submitted_at" IS NOT NULL AND typeof("submitted_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "expires_at" IS NOT NULL AND typeof("expires_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "dispatched_at" IS NOT NULL AND typeof("dispatched_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "retain_until" IS NOT NULL AND typeof("retain_until") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_offline_jobs WHERE "updated_at" IS NOT NULL AND typeof("updated_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "organizations") = (SELECT count(*) FROM _0025_organizations) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_organizations WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN (SELECT count(*) FROM "users") = (SELECT count(*) FROM _0025_users) THEN 1 ELSE 0 END;
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM _0025_users WHERE "created_at" IS NOT NULL AND typeof("created_at") != 'integer';
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "bulk_transfers" WHERE "direction" IS NOT NULL AND "direction" NOT IN ('export','upload');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "bulk_transfers" WHERE "status" IS NOT NULL AND "status" NOT IN ('pending','initializing','uploading','completing','ready','delivering','completed','cancelled','failed','expired');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "agents" WHERE "kind" IS NOT NULL AND "kind" NOT IN ('account','anonymous_oauth','anonymous_static');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "status" IS NOT NULL AND "status" NOT IN ('pending','active','ended');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "ended_reason" IS NOT NULL AND "ended_reason" NOT IN ('cancelled','denied','revoked','expired','computer_removed');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "file_mode" IS NOT NULL AND "file_mode" NOT IN ('all','selected');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connections" WHERE "shell_mode" IS NOT NULL AND "shell_mode" NOT IN ('sandboxed','full');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "connection_folders" WHERE "mode" IS NOT NULL AND "mode" NOT IN ('allow','block');
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM "offline_jobs" WHERE "status" IS NOT NULL AND "status" NOT IN ('queued','dispatched','completed','cancelled','expired','failed','outcome_unknown');
DROP TRIGGER connections_created;
DROP TRIGGER connections_idle;
DROP TABLE "auth_session";
DROP TABLE "auth_account";
DROP TABLE "bulk_parts";
DROP TABLE "bulk_links";
DROP TABLE "users";
DROP TABLE "organizations";
DROP TABLE "offline_jobs";
DROP TABLE "mcp_oauth_tokens";
DROP TABLE "mcp_oauth_requests";
DROP TABLE "mcp_oauth_refresh_tokens";
DROP TABLE "mcp_oauth_connections";
DROP TABLE "mcp_oauth_clients";
DROP TABLE "mcp_oauth_account_clients";
DROP TABLE "devices";
DROP TABLE "device_folders";
DROP TABLE "device_enrollments";
DROP TABLE "device_accounts";
DROP TABLE "connections";
DROP TABLE "connection_request_limits";
DROP TABLE "connection_folders";
DROP TABLE "bulk_transfers";
DROP TABLE "auth_verification";
DROP TABLE "auth_user";
DROP TABLE "auth_rate_limit";
DROP TABLE "apps";
DROP TABLE "agents";
DROP TABLE "agent_tokens";
DROP TABLE "operations";
DROP TABLE "device_portal_tokens";
CREATE TABLE `agent_tokens` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL UNIQUE,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text,
	`operations` text NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`oauth_connection_id` text,
	CONSTRAINT `fk_agent_tokens_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`),
	CONSTRAINT `fk_agent_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`),
	CONSTRAINT `fk_agent_tokens_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `fk_agent_tokens_oauth_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`oauth_connection_id`) REFERENCES `mcp_oauth_connections`(`id`)
);

CREATE TABLE `agents` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL UNIQUE,
	`account_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`source` text DEFAULT 'connection' NOT NULL,
	`client_name` text,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_at_ms` integer NOT NULL,
	`expires_at` integer,
	`idle_since` integer,
	`revoked_at` integer,
	`claim_hash` text,
	`claim_expires_at` integer,
	`connection_day` integer,
	`connections_today` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `fk_agents_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`),
	CONSTRAINT `fk_agents_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`),
	CONSTRAINT "agents_check_0" CHECK(kind IN ('account','anonymous_oauth','anonymous_static')),
	CONSTRAINT "agents_check_1" CHECK((kind='account' AND account_id IS NOT NULL) OR (kind!='account' AND account_id IS NULL))
);

CREATE TABLE `apps` (
	`id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL UNIQUE,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	CONSTRAINT `fk_apps_organization_id_organizations_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`)
);

CREATE TABLE `auth_account` (
	`id` text PRIMARY KEY,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` integer,
	`refreshTokenExpiresAt` integer,
	`scope` text,
	`password` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	CONSTRAINT `fk_auth_account_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE
);

CREATE TABLE `auth_rate_limit` (
	`id` text PRIMARY KEY,
	`key` text NOT NULL UNIQUE,
	`count` integer NOT NULL,
	`lastRequest` integer NOT NULL
);

CREATE TABLE `auth_session` (
	`id` text PRIMARY KEY,
	`expiresAt` integer NOT NULL,
	`token` text NOT NULL UNIQUE,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`ipAddress` text,
	`userAgent` text,
	`userId` text NOT NULL,
	CONSTRAINT `fk_auth_session_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE
);

CREATE TABLE `auth_user` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`email` text NOT NULL UNIQUE,
	`emailVerified` integer DEFAULT false NOT NULL,
	`image` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);

CREATE TABLE `auth_verification` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);

CREATE TABLE `bulk_links` (
	`token_hash` text PRIMARY KEY,
	`transfer_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_bulk_links_transfer_id_bulk_transfers_id_fk` FOREIGN KEY (`transfer_id`) REFERENCES `bulk_transfers`(`id`) ON DELETE CASCADE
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

CREATE TABLE `bulk_transfers` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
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
	CONSTRAINT `fk_bulk_transfers_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`),
	CONSTRAINT `fk_bulk_transfers_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT "bulk_transfers_check_0" CHECK(direction IN ('export', 'upload'))
);

CREATE TABLE `connection_folders` (
	`connection_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`mode` text NOT NULL,
	CONSTRAINT `connection_folders_pk` PRIMARY KEY(`connection_id`, `folder_id`),
	CONSTRAINT `fk_connection_folders_connection_id_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`),
	CONSTRAINT `fk_connection_folders_folder_id_device_folders_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `device_folders`(`id`),
	CONSTRAINT "connection_folders_check_0" CHECK(mode IN ('allow','block'))
);

CREATE TABLE `connection_request_limits` (
	`key` text PRIMARY KEY,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);

CREATE TABLE `connections` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text,
	`status` text NOT NULL,
	`ended_reason` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_at_ms` integer NOT NULL,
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
	`scope` text DEFAULT 'full_user' NOT NULL,
	`extension_requested_at` integer,
	`extension_requested_by_account` text,
	`extension_last_requested_at` integer,
	CONSTRAINT `fk_connections_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`),
	CONSTRAINT `fk_connections_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`),
	CONSTRAINT `fk_connections_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `fk_connections_extension_requested_by_account_auth_user_id_fk` FOREIGN KEY (`extension_requested_by_account`) REFERENCES `auth_user`(`id`),
	CONSTRAINT "connections_check_0" CHECK(status IN ('pending','active','ended')),
	CONSTRAINT "connections_check_1" CHECK(ended_reason IN ('cancelled','denied','revoked','expired','computer_removed')),
	CONSTRAINT "connections_check_2" CHECK(file_mode IN ('all','selected')),
	CONSTRAINT "connections_check_3" CHECK(shell_mode IN ('sandboxed','full')),
	CONSTRAINT "connections_check_4" CHECK(status!='active' OR (device_id IS NOT NULL AND approved_at IS NOT NULL)),
	CONSTRAINT "connections_check_5" CHECK((status='ended' AND ended_reason IS NOT NULL AND ended_at IS NOT NULL) OR
        (status!='ended' AND ended_reason IS NULL AND ended_at IS NULL)),
	CONSTRAINT "connections_check_6" CHECK(status!='pending' OR (device_id IS NULL AND expires_at IS NOT NULL))
);

CREATE TABLE `device_accounts` (
	`device_id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`operations` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	CONSTRAINT `fk_device_accounts_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `fk_device_accounts_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`)
);

CREATE TABLE `device_enrollments` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`code_hash` text NOT NULL UNIQUE,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`device_id` text,
	`access_duration_seconds` integer DEFAULT 86400 NOT NULL,
	CONSTRAINT `fk_device_enrollments_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`),
	CONSTRAINT `fk_device_enrollments_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`)
);

CREATE TABLE `device_folders` (
	`id` text PRIMARY KEY,
	`device_id` text NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	CONSTRAINT `fk_device_folders_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`),
	CONSTRAINT `device_folders_device_id_path_unique` UNIQUE(`device_id`,`path`)
);

CREATE TABLE `devices` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`token_hash` text NOT NULL UNIQUE,
	`paused` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`last_seen_at` integer,
	`protocol` integer DEFAULT 1 NOT NULL
);

CREATE TABLE `mcp_oauth_account_clients` (
	`account_id` text NOT NULL,
	`client_id` text NOT NULL,
	`user_id` text NOT NULL,
	CONSTRAINT `mcp_oauth_account_clients_pk` PRIMARY KEY(`account_id`, `client_id`),
	CONSTRAINT `fk_mcp_oauth_account_clients_account_id_auth_user_id_fk` FOREIGN KEY (`account_id`) REFERENCES `auth_user`(`id`),
	CONSTRAINT `fk_mcp_oauth_account_clients_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`)
);

CREATE TABLE `mcp_oauth_clients` (
	`id` text PRIMARY KEY,
	`metadata` text NOT NULL,
	`created_at` integer NOT NULL
);

CREATE TABLE `mcp_oauth_connections` (
	`id` text PRIMARY KEY,
	`anchor_token_id` text NOT NULL UNIQUE,
	`client_id` text NOT NULL,
	`resource` text NOT NULL,
	`expires_at` integer,
	`revoked_at` integer,
	CONSTRAINT `fk_mcp_oauth_connections_anchor_token_id_agent_tokens_id_fk` FOREIGN KEY (`anchor_token_id`) REFERENCES `agent_tokens`(`id`)
);

CREATE TABLE `mcp_oauth_refresh_tokens` (
	`token_hash` text PRIMARY KEY,
	`connection_id` text NOT NULL,
	`used_at` integer,
	CONSTRAINT `fk_mcp_oauth_refresh_tokens_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`)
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
	CONSTRAINT `fk_mcp_oauth_requests_token_id_agent_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`),
	CONSTRAINT `fk_mcp_oauth_requests_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`)
);

CREATE TABLE `mcp_oauth_tokens` (
	`token_hash` text PRIMARY KEY,
	`token_id` text NOT NULL,
	`resource` text NOT NULL,
	`expires_at` integer NOT NULL,
	`connection_id` text,
	CONSTRAINT `fk_mcp_oauth_tokens_token_id_agent_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `agent_tokens`(`id`),
	CONSTRAINT `fk_mcp_oauth_tokens_connection_id_mcp_oauth_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `mcp_oauth_connections`(`id`)
);

CREATE TABLE `offline_jobs` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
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
	`updated_at` integer
);

CREATE TABLE `organizations` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);

CREATE TABLE `users` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`external_id` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	CONSTRAINT `fk_users_app_id_apps_id_fk` FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`),
	CONSTRAINT `users_app_id_external_id_unique` UNIQUE(`app_id`,`external_id`)
);

CREATE INDEX `agent_tokens_app_user` ON `agent_tokens` (`app_id`,`user_id`);
CREATE UNIQUE INDEX `agents_claim_hash` ON `agents` (`claim_hash`) WHERE claim_hash IS NOT NULL;
CREATE INDEX `agents_account` ON `agents` (`account_id`);
CREATE INDEX `auth_account_user` ON `auth_account` (`userId`);
CREATE INDEX `auth_session_user` ON `auth_session` (`userId`);
CREATE INDEX `auth_verification_identifier` ON `auth_verification` (`identifier`);
CREATE INDEX `bulk_links_expiry` ON `bulk_links` (`expires_at`);
CREATE INDEX `bulk_transfers_expiry` ON `bulk_transfers` (`expires_at`);
CREATE INDEX `connections_expiry` ON `connections` (`status`,`expires_at`);
CREATE INDEX `connections_device_status` ON `connections` (`device_id`,`status`);
CREATE INDEX `connections_agent_status` ON `connections` (`user_id`,`status`);
CREATE UNIQUE INDEX `connections_active_computer` ON `connections` (`user_id`,`device_id`) WHERE status='active';
CREATE INDEX `device_accounts_owner` ON `device_accounts` (`account_id`);
CREATE INDEX `mcp_oauth_refresh_connection` ON `mcp_oauth_refresh_tokens` (`connection_id`);
CREATE INDEX `mcp_oauth_requests_expiry` ON `mcp_oauth_requests` (`expires_at`);
CREATE INDEX `mcp_oauth_tokens_expiry` ON `mcp_oauth_tokens` (`expires_at`);
CREATE INDEX `offline_jobs_retention` ON `offline_jobs` (`retain_until`);
CREATE INDEX `offline_jobs_device_status` ON `offline_jobs` (`device_id`,`status`,`submitted_at`);

INSERT INTO "agent_tokens" ("id", "token_hash", "app_id", "user_id", "device_id", "operations", "expires_at", "revoked_at", "created_at", "oauth_connection_id") SELECT "id", "token_hash", "app_id", "user_id", "device_id", "operations", "expires_at", "revoked_at", "created_at", "oauth_connection_id" FROM _0025_agent_tokens;
INSERT INTO "agents" ("id", "user_id", "account_id", "kind", "name", "source", "client_name", "last_seen_at", "created_at", "created_at_ms", "expires_at", "idle_since", "revoked_at", "claim_hash", "claim_expires_at", "connection_day", "connections_today") SELECT "id", "user_id", "account_id", "kind", "name", "source", "client_name", "last_seen_at", "created_at", "created_at_ms", "expires_at", "idle_since", "revoked_at", "claim_hash", "claim_expires_at", "connection_day", "connections_today" FROM _0025_agents;
INSERT INTO "apps" ("id", "organization_id", "name", "token_hash", "created_at") SELECT "id", "organization_id", "name", "token_hash", "created_at" FROM _0025_apps;
INSERT INTO "auth_account" ("id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt", "scope", "password", "createdAt", "updatedAt") SELECT "id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt", "scope", "password", "createdAt", "updatedAt" FROM _0025_auth_account;
INSERT INTO "auth_rate_limit" ("id", "key", "count", "lastRequest") SELECT "id", "key", "count", "lastRequest" FROM _0025_auth_rate_limit;
INSERT INTO "auth_session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "ipAddress", "userAgent", "userId") SELECT "id", "expiresAt", "token", "createdAt", "updatedAt", "ipAddress", "userAgent", "userId" FROM _0025_auth_session;
INSERT INTO "auth_user" ("id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt") SELECT "id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt" FROM _0025_auth_user;
INSERT INTO "auth_verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") SELECT "id", "identifier", "value", "expiresAt", "createdAt", "updatedAt" FROM _0025_auth_verification;
INSERT INTO "bulk_links" ("token_hash", "transfer_id", "expires_at") SELECT "token_hash", "transfer_id", "expires_at" FROM _0025_bulk_links;
INSERT INTO "bulk_parts" ("transfer_id", "part_number", "etag", "bytes", "sha256") SELECT "transfer_id", "part_number", "etag", "bytes", "sha256" FROM _0025_bulk_parts;
INSERT INTO "bulk_transfers" ("id", "app_id", "user_id", "device_id", "credential_hash", "direction", "status", "object_key", "upload_id", "capability_hash", "size", "error", "expires_at", "created_at", "policy_hash") SELECT "id", "app_id", "user_id", "device_id", "credential_hash", "direction", "status", "object_key", "upload_id", "capability_hash", "size", "error", "expires_at", "created_at", "policy_hash" FROM _0025_bulk_transfers;
INSERT INTO "connection_folders" ("connection_id", "folder_id", "mode") SELECT "connection_id", "folder_id", "mode" FROM _0025_connection_folders;
INSERT INTO "connection_request_limits" ("key", "count", "expires_at") SELECT "key", "count", "expires_at" FROM _0025_connection_request_limits;
INSERT INTO "connections" ("id", "app_id", "user_id", "device_id", "status", "ended_reason", "created_at", "created_at_ms", "approved_at", "ended_at", "expires_at", "requested_expires_at", "setup_key_hash", "pairing_code_hash", "pairing_inspected_at", "pairing_used_at", "requested_operations", "operations", "file_mode", "shell_mode", "mcp_servers", "scope", "extension_requested_at", "extension_requested_by_account", "extension_last_requested_at") SELECT "id", "app_id", "user_id", "device_id", "status", "ended_reason", "created_at", "created_at_ms", "approved_at", "ended_at", "expires_at", "requested_expires_at", "setup_key_hash", "pairing_code_hash", "pairing_inspected_at", "pairing_used_at", "requested_operations", "operations", "file_mode", "shell_mode", "mcp_servers", "scope", "extension_requested_at", "extension_requested_by_account", "extension_last_requested_at" FROM _0025_connections;
INSERT INTO "device_accounts" ("device_id", "account_id", "operations", "created_at") SELECT "device_id", "account_id", "operations", "created_at" FROM _0025_device_accounts;
INSERT INTO "device_enrollments" ("id", "account_id", "code_hash", "expires_at", "used_at", "device_id", "access_duration_seconds") SELECT "id", "account_id", "code_hash", "expires_at", "used_at", "device_id", "access_duration_seconds" FROM _0025_device_enrollments;
INSERT INTO "device_folders" ("id", "device_id", "name", "path") SELECT "id", "device_id", "name", "path" FROM _0025_device_folders;
INSERT INTO "devices" ("id", "name", "token_hash", "paused", "created_at", "last_seen_at", "protocol") SELECT "id", "name", "token_hash", "paused", "created_at", "last_seen_at", "protocol" FROM _0025_devices;
INSERT INTO "mcp_oauth_account_clients" ("account_id", "client_id", "user_id") SELECT "account_id", "client_id", "user_id" FROM _0025_mcp_oauth_account_clients;
INSERT INTO "mcp_oauth_clients" ("id", "metadata", "created_at") SELECT "id", "metadata", "created_at" FROM _0025_mcp_oauth_clients;
INSERT INTO "mcp_oauth_connections" ("id", "anchor_token_id", "client_id", "resource", "expires_at", "revoked_at") SELECT "id", "anchor_token_id", "client_id", "resource", "expires_at", "revoked_at" FROM _0025_mcp_oauth_connections;
INSERT INTO "mcp_oauth_refresh_tokens" ("token_hash", "connection_id", "used_at") SELECT "token_hash", "connection_id", "used_at" FROM _0025_mcp_oauth_refresh_tokens;
INSERT INTO "mcp_oauth_requests" ("id_hash", "client_id", "redirect_uri", "state", "challenge", "resource", "expires_at", "token_id", "code_hash", "client_name", "connection_id") SELECT "id_hash", "client_id", "redirect_uri", "state", "challenge", "resource", "expires_at", "token_id", "code_hash", "client_name", "connection_id" FROM _0025_mcp_oauth_requests;
INSERT INTO "mcp_oauth_tokens" ("token_hash", "token_id", "resource", "expires_at", "connection_id") SELECT "token_hash", "token_id", "resource", "expires_at", "connection_id" FROM _0025_mcp_oauth_tokens;
INSERT INTO "offline_jobs" ("id", "app_id", "user_id", "device_id", "credential_hash", "credential_access_hash", "credential_resource", "credential_connection_id", "credential_expires_at", "grant_id", "grant_expires_at", "operation", "args", "status", "submitted_at", "expires_at", "dispatched_at", "retain_until", "reply", "error", "origin", "updated_at") SELECT "id", "app_id", "user_id", "device_id", "credential_hash", "credential_access_hash", "credential_resource", "credential_connection_id", "credential_expires_at", "grant_id", "grant_expires_at", "operation", "args", "status", "submitted_at", "expires_at", "dispatched_at", "retain_until", "reply", "error", "origin", "updated_at" FROM _0025_offline_jobs;
INSERT INTO "organizations" ("id", "name", "created_at") SELECT "id", "name", "created_at" FROM _0025_organizations;
INSERT INTO "users" ("id", "app_id", "external_id", "created_at") SELECT "id", "app_id", "external_id", "created_at" FROM _0025_users;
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
INSERT INTO _0025_assert SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM pragma_foreign_key_check;
DROP TABLE _0025_agent_tokens;
DROP TABLE _0025_agents;
DROP TABLE _0025_apps;
DROP TABLE _0025_auth_account;
DROP TABLE _0025_auth_rate_limit;
DROP TABLE _0025_auth_session;
DROP TABLE _0025_auth_user;
DROP TABLE _0025_auth_verification;
DROP TABLE _0025_bulk_links;
DROP TABLE _0025_bulk_parts;
DROP TABLE _0025_bulk_transfers;
DROP TABLE _0025_connection_folders;
DROP TABLE _0025_connection_request_limits;
DROP TABLE _0025_connections;
DROP TABLE _0025_device_accounts;
DROP TABLE _0025_device_enrollments;
DROP TABLE _0025_device_folders;
DROP TABLE _0025_devices;
DROP TABLE _0025_mcp_oauth_account_clients;
DROP TABLE _0025_mcp_oauth_clients;
DROP TABLE _0025_mcp_oauth_connections;
DROP TABLE _0025_mcp_oauth_refresh_tokens;
DROP TABLE _0025_mcp_oauth_requests;
DROP TABLE _0025_mcp_oauth_tokens;
DROP TABLE _0025_offline_jobs;
DROP TABLE _0025_organizations;
DROP TABLE _0025_users;
DROP TABLE _0025_assert;
