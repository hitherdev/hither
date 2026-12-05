CREATE TABLE `oauthAccessToken` (
	`id` text PRIMARY KEY,
	`token` text UNIQUE,
	`clientId` text NOT NULL,
	`sessionId` text,
	`userId` text,
	`referenceId` text,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`refreshId` text,
	`expiresAt` integer,
	`createdAt` integer,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauthAccessToken_clientId_oauthClient_clientId_fk` FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthAccessToken_sessionId_auth_session_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `auth_session`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthAccessToken_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthAccessToken_refreshId_oauthRefreshToken_id_fk` FOREIGN KEY (`refreshId`) REFERENCES `oauthRefreshToken`(`id`) ON DELETE CASCADE
);

CREATE TABLE `oauth_agents` (
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`agent_id` text NOT NULL,
	CONSTRAINT `fk_oauth_agents_user_id_auth_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_agents_client_id_oauthClient_clientId_fk` FOREIGN KEY (`client_id`) REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_agents_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE
);

CREATE TABLE `oauthClient` (
	`id` text PRIMARY KEY,
	`clientId` text NOT NULL UNIQUE,
	`clientSecret` text,
	`clientDiscoveryId` text,
	`disabled` integer DEFAULT false,
	`skipConsent` integer,
	`enableEndSession` integer,
	`subjectType` text,
	`scopes` text,
	`clientCredentialsScopes` text DEFAULT '[]',
	`userId` text,
	`createdAt` integer,
	`updatedAt` integer,
	`name` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`softwareId` text,
	`softwareVersion` text,
	`softwareStatement` text,
	`redirectUris` text NOT NULL,
	`postLogoutRedirectUris` text,
	`backchannelLogoutUri` text,
	`backchannelLogoutSessionRequired` integer,
	`tokenEndpointAuthMethod` text,
	`applicationType` text,
	`jwks` text,
	`jwksUri` text,
	`grantTypes` text,
	`responseTypes` text,
	`requirePKCE` integer,
	`dpopBoundAccessTokens` integer DEFAULT false,
	`referenceId` text,
	`metadata` text,
	CONSTRAINT `fk_oauthClient_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE
);

CREATE TABLE `oauthClientAssertion` (
	`id` text PRIMARY KEY,
	`expiresAt` integer NOT NULL
);

CREATE TABLE `oauthClientResource` (
	`id` text PRIMARY KEY,
	`clientId` text NOT NULL,
	`resourceId` text NOT NULL,
	`metadata` text,
	`createdAt` integer,
	CONSTRAINT `fk_oauthClientResource_clientId_oauthClient_clientId_fk` FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthClientResource_resourceId_oauthResource_identifier_fk` FOREIGN KEY (`resourceId`) REFERENCES `oauthResource`(`identifier`) ON DELETE CASCADE
);

CREATE TABLE `oauthConsent` (
	`id` text PRIMARY KEY,
	`clientId` text NOT NULL,
	`userId` text,
	`referenceId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`scopes` text NOT NULL,
	`createdAt` integer,
	`updatedAt` integer,
	CONSTRAINT `fk_oauthConsent_clientId_oauthClient_clientId_fk` FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthConsent_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE
);

CREATE TABLE `oauthRefreshToken` (
	`id` text PRIMARY KEY,
	`token` text NOT NULL UNIQUE,
	`clientId` text NOT NULL,
	`sessionId` text,
	`userId` text NOT NULL,
	`referenceId` text,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`expiresAt` integer,
	`createdAt` integer,
	`revoked` integer,
	`rotatedAt` integer,
	`rotationReplayResponse` text,
	`rotationReplayExpiresAt` integer,
	`authTime` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauthRefreshToken_clientId_oauthClient_clientId_fk` FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthRefreshToken_sessionId_auth_session_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `auth_session`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauthRefreshToken_userId_auth_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `auth_user`(`id`) ON DELETE CASCADE
);

CREATE TABLE `oauthResource` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL UNIQUE,
	`name` text NOT NULL,
	`accessTokenTtl` integer,
	`refreshTokenTtl` integer,
	`signingAlgorithm` text,
	`signingKeyId` text,
	`allowedScopes` text,
	`customClaims` text,
	`dpopBoundAccessTokensRequired` integer DEFAULT false,
	`disabled` integer DEFAULT false,
	`createdAt` integer,
	`updatedAt` integer,
	`policyVersion` integer DEFAULT 1,
	`metadata` text
);

ALTER TABLE `auth_user` ADD `isGuest` integer DEFAULT false NOT NULL;
PRAGMA foreign_keys=OFF;
CREATE TABLE `__new_agent_tokens` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL UNIQUE,
	`agent_id` text NOT NULL,
	`device_id` text,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	CONSTRAINT `fk_agent_tokens_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `agent_tokens_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`)
);

INSERT INTO `__new_agent_tokens`(`id`, `token_hash`, `agent_id`, `device_id`, `expires_at`, `revoked_at`, `created_at`) SELECT `id`, `token_hash`, `agent_id`, `device_id`, `expires_at`, `revoked_at`, `created_at` FROM `agent_tokens` WHERE agent_id IN (SELECT id FROM agents WHERE kind='anonymous_static');
DROP TABLE `agent_tokens`;
ALTER TABLE `__new_agent_tokens` RENAME TO `agent_tokens`;
PRAGMA foreign_keys=ON;
DROP INDEX IF EXISTS `mcp_oauth_refresh_connection`;
DROP INDEX IF EXISTS `mcp_oauth_requests_expiry`;
DROP INDEX IF EXISTS `mcp_oauth_tokens_expiry`;
CREATE INDEX `agent_tokens_agent` ON `agent_tokens` (`agent_id`);
CREATE INDEX `oauthAccessToken_clientId` ON `oauthAccessToken` (`clientId`);
CREATE INDEX `oauthAccessToken_sessionId` ON `oauthAccessToken` (`sessionId`);
CREATE INDEX `oauthAccessToken_userId` ON `oauthAccessToken` (`userId`);
CREATE INDEX `oauthAccessToken_authorizationCodeId` ON `oauthAccessToken` (`authorizationCodeId`);
CREATE INDEX `oauthAccessToken_refreshId` ON `oauthAccessToken` (`refreshId`);
CREATE UNIQUE INDEX `oauth_agents_subject` ON `oauth_agents` (`user_id`,`client_id`);
CREATE INDEX `oauthClient_userId` ON `oauthClient` (`userId`);
CREATE INDEX `oauthClientResource_clientId` ON `oauthClientResource` (`clientId`);
CREATE INDEX `oauthClientResource_resourceId` ON `oauthClientResource` (`resourceId`);
CREATE UNIQUE INDEX `oauthClientResource_unique_0` ON `oauthClientResource` (`clientId`,`resourceId`);
CREATE INDEX `oauthConsent_clientId` ON `oauthConsent` (`clientId`);
CREATE INDEX `oauthConsent_userId` ON `oauthConsent` (`userId`);
CREATE INDEX `oauthRefreshToken_clientId` ON `oauthRefreshToken` (`clientId`);
CREATE INDEX `oauthRefreshToken_sessionId` ON `oauthRefreshToken` (`sessionId`);
CREATE INDEX `oauthRefreshToken_userId` ON `oauthRefreshToken` (`userId`);
CREATE INDEX `oauthRefreshToken_authorizationCodeId` ON `oauthRefreshToken` (`authorizationCodeId`);
DROP TABLE `mcp_oauth_account_clients`;
DROP TABLE `mcp_oauth_clients`;
DROP TABLE `mcp_oauth_connections`;
DROP TABLE `mcp_oauth_refresh_tokens`;
DROP TABLE `mcp_oauth_requests`;
DROP TABLE `mcp_oauth_tokens`;

CREATE TRIGGER oauth_client_capacity BEFORE INSERT ON oauthClient
WHEN (SELECT count(*) FROM oauthClient) >= 10000
BEGIN SELECT RAISE(ABORT, 'registration_capacity_reached'); END;
