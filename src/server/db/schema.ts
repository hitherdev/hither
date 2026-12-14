import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  unique,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/sqlite-core";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import type { FolderRules, Permissions } from "../../shared/permissions";

/** An MCP server the machine shares, by its helper ID and label. */
export interface SharedServer {
  id: string;
  name: string;
}

export const devices = sqliteTable(
  "devices",
  {
    id: text("id"),
    name: text("name").notNull(),
    token_hash: text("token_hash").notNull(),
    removed_at: integer("removed_at", { mode: "timestamp_ms" }),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`),
    last_seen_at: integer("last_seen_at", { mode: "timestamp_ms" }),
    protocol: integer("protocol").notNull().default(sql.raw("1")),
    notify_agents: integer("notify_agents", { mode: "boolean" })
      .notNull()
      .default(true),
  },
  (t) => [primaryKey({ columns: [t.id] }), unique().on(t.token_hash)]
);

export const authUser = sqliteTable(
  "auth_user",
  {
    id: text("id"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: integer("emailVerified", { mode: "boolean" })
      .notNull()
      .default(false),
    image: text("image"),
    isGuest: integer("isGuest", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.id] }), unique().on(t.email)]
);

export const authSession = sqliteTable(
  "auth_session",
  {
    id: text("id"),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: text("userId")
      .notNull()
      .references((): AnySQLiteColumn => authUser.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    index("auth_session_user").on(t.userId),
    unique().on(t.token),
  ]
);

export const authAccount = sqliteTable(
  "auth_account",
  {
    id: text("id"),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: text("userId")
      .notNull()
      .references((): AnySQLiteColumn => authUser.id, { onDelete: "cascade" }),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: integer("accessTokenExpiresAt", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refreshTokenExpiresAt", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    index("auth_account_user").on(t.userId),
  ]
);

export const authVerification = sqliteTable(
  "auth_verification",
  {
    id: text("id"),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    index("auth_verification_identifier").on(t.identifier),
  ]
);

export const connectionRequestLimits = sqliteTable(
  "connection_request_limits",
  {
    key: text("key"),
    count: integer("count").notNull(),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.key] })]
);

export const deviceAccounts = sqliteTable(
  "device_accounts",
  {
    device_id: text("device_id").references((): AnySQLiteColumn => devices.id),
    account_id: text("account_id")
      .notNull()
      .references((): AnySQLiteColumn => authUser.id),
    permissions: text("permissions", { mode: "json" }).$type<Permissions>(),
    /**
     * What the person at the machine let this account give other agents,
     * mirrored from the helper's own record; null when it may give none.
     */
    shareable_permissions: text("shareable_permissions", {
      mode: "json",
    }).$type<Permissions>(),
    /** The MCP servers selected for sharing; the category alone shares none. */
    shareable_mcp: text("shareable_mcp", { mode: "json" }).$type<
      SharedServer[]
    >(),
    /** Folder rules the shared file access keeps, as the machine approved them. */
    shareable_folders: text("shareable_folders", { mode: "json" })
      .$type<FolderRules>()
      .notNull()
      .default(sql.raw(`'{"allow":[],"block":[]}'`)),
    /** Raised by the helper on every local change to the sharing limit. */
    trust_revision: integer("trust_revision").notNull().default(sql.raw("0")),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`),
  },
  (t) => [
    primaryKey({ columns: [t.device_id] }),
    index("device_accounts_owner").on(t.account_id),
  ]
);

export const deviceEnrollments = sqliteTable(
  "device_enrollments",
  {
    id: text("id"),
    account_id: text("account_id")
      .notNull()
      .references((): AnySQLiteColumn => authUser.id),
    code_hash: text("code_hash").notNull(),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    used_at: integer("used_at", { mode: "timestamp_ms" }),
    device_id: text("device_id").references((): AnySQLiteColumn => devices.id),
    access_duration_seconds: integer("access_duration_seconds")
      .notNull()
      .default(sql.raw("86400")),
  },
  (t) => [primaryKey({ columns: [t.id] }), unique().on(t.code_hash)]
);

export const deviceFolders = sqliteTable(
  "device_folders",
  {
    id: text("id"),
    device_id: text("device_id")
      .notNull()
      .references((): AnySQLiteColumn => devices.id),
    name: text("name").notNull(),
    path: text("path").notNull(),
  },
  (t) => [primaryKey({ columns: [t.id] }), unique().on(t.device_id, t.path)]
);

/** One live webhook subscription, as the dashboard shows it. */
export interface WebhookEntry {
  host: string;
  expiresAt: number;
}

export const agents = sqliteTable(
  "agents",
  {
    id: text("id"),
    account_id: text("account_id").references(
      (): AnySQLiteColumn => authUser.id
    ),
    kind: text("kind", {
      enum: ["account", "anonymous_oauth"],
    }).notNull(),
    name: text("name").notNull(),
    source: text("source").notNull().default(sql.raw("'connection'")),
    client_name: text("client_name"),
    client_version: text("client_version"),
    last_seen_at: integer("last_seen_at", { mode: "timestamp_ms" }),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }),
    idle_since: integer("idle_since", { mode: "timestamp_ms" }),
    revoked_at: integer("revoked_at", { mode: "timestamp_ms" }),
    // Written by the agent's AgentEvents object whenever its subscriptions change.
    event_webhooks: text("event_webhooks_json", { mode: "json" }).$type<
      WebhookEntry[]
    >(),
    claim_hash: text("claim_hash"),
    claim_expires_at: integer("claim_expires_at", { mode: "timestamp_ms" }),
    connection_day: integer("connection_day"),
    connections_today: integer("connections_today")
      .notNull()
      .default(sql.raw("0")),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    uniqueIndex("agents_claim_hash")
      .on(t.claim_hash)
      .where(sql.raw("claim_hash IS NOT NULL")),
    index("agents_account").on(t.account_id),
    check("agents_check_0", sql.raw("kind IN ('account','anonymous_oauth')")),
    check(
      "agents_check_1",
      sql.raw(
        "(kind='account' AND account_id IS NOT NULL) OR (kind!='account' AND account_id IS NULL)"
      )
    ),
  ]
);

export const connections = sqliteTable(
  "connections",
  {
    id: text("id"),
    agent_id: text("agent_id")
      .notNull()
      .references((): AnySQLiteColumn => agents.id, { onDelete: "cascade" }),
    device_id: text("device_id").references((): AnySQLiteColumn => devices.id),
    status: text("status", { enum: ["pending", "active", "ended"] }).notNull(),
    ended_reason: text("ended_reason", {
      enum: ["cancelled", "denied", "revoked", "expired", "computer_removed"],
    }),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`),
    approved_at: integer("approved_at", { mode: "timestamp_ms" }),
    ended_at: integer("ended_at", { mode: "timestamp_ms" }),
    setup_expires_at: integer("setup_expires_at", { mode: "timestamp_ms" }),
    access_expires_at: integer("access_expires_at", { mode: "timestamp_ms" }),
    setup_key_hash: text("setup_key_hash"),
    pairing_code_hash: text("pairing_code_hash"),
    pairing_inspected_at: integer("pairing_inspected_at", {
      mode: "timestamp_ms",
    }),
    pairing_used_at: integer("pairing_used_at", { mode: "timestamp_ms" }),
    requested_permissions: text("requested_permissions", { mode: "json" })
      .$type<Permissions>()
      .notNull(),
    permissions: text("permissions", { mode: "json" })
      .$type<Permissions>()
      .notNull(),
    /** What the person approved at the machine; account edits only narrow it. */
    approved_permissions: text("approved_permissions", {
      mode: "json",
    }).$type<Permissions>(),
    /**
     * The folder rules, as paths, in force when the machine approved it. An
     * account edit may narrow them, never add an allowed path outside them or
     * lift one of their blocks, whatever folder IDs it names.
     */
    approved_folders: text("approved_folders", { mode: "json" })
      .$type<FolderRules>()
      .notNull()
      .default(sql.raw(`'{"allow":[],"block":[]}'`)),
    file_mode: text("file_mode", { enum: ["all", "selected"] })
      .notNull()
      .default(sql.raw("'all'")),
    /** Null reaches every enabled server; a list reaches only those IDs. */
    mcp_servers: text("mcp_servers", { mode: "json" }).$type<string[]>(),
    /** Set when the machine's trusted account granted this remotely, at that sharing revision. */
    trust_revision: integer("trust_revision"),
    extension_requested_at: integer("extension_requested_at", {
      mode: "timestamp_ms",
    }),
    extension_requested_by_account: text(
      "extension_requested_by_account"
    ).references((): AnySQLiteColumn => authUser.id),
    extension_cooldown_started_at: integer("extension_cooldown_started_at", {
      mode: "timestamp_ms",
    }),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    index("connections_setup_expiry").on(t.status, t.setup_expires_at),
    index("connections_access_expiry").on(t.status, t.access_expires_at),
    index("connections_device_status").on(t.device_id, t.status),
    index("connections_agent_status").on(t.agent_id, t.status),
    uniqueIndex("connections_active_computer")
      .on(t.agent_id, t.device_id)
      .where(sql.raw("status='active'")),
    unique().on(t.pairing_code_hash),
    unique().on(t.setup_key_hash),
    check(
      "connections_check_0",
      sql.raw("status IN ('pending','active','ended')")
    ),
    check(
      "connections_check_1",
      sql.raw(
        "ended_reason IN ('cancelled','denied','revoked','expired','computer_removed')"
      )
    ),
    check("connections_check_2", sql.raw("file_mode IN ('all','selected')")),
    check(
      "connections_check_4",
      sql.raw(
        "status!='active' OR (device_id IS NOT NULL AND approved_at IS NOT NULL)"
      )
    ),
    check(
      "connections_check_5",
      sql.raw(
        "(status='ended' AND ended_reason IS NOT NULL AND ended_at IS NOT NULL) OR\n        (status!='ended' AND ended_reason IS NULL AND ended_at IS NULL)"
      )
    ),
    check(
      "connections_check_6",
      sql.raw(
        "status!='pending' OR (device_id IS NULL AND setup_expires_at IS NOT NULL)"
      )
    ),
  ]
);

export const connectionFolders = sqliteTable(
  "connection_folders",
  {
    connection_id: text("connection_id")
      .notNull()
      .references((): AnySQLiteColumn => connections.id, {
        onDelete: "cascade",
      }),
    folder_id: text("folder_id")
      .notNull()
      .references((): AnySQLiteColumn => deviceFolders.id),
    mode: text("mode", { enum: ["allow", "block"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.connection_id, t.folder_id] }),
    check("connection_folders_check_0", sql.raw("mode IN ('allow','block')")),
  ]
);

export const oauthClient = sqliteTable(
  "oauthClient",
  {
    id: text("id").primaryKey(),
    clientId: text("clientId").notNull().unique(),
    clientSecret: text("clientSecret"),
    clientDiscoveryId: text("clientDiscoveryId"),
    disabled: integer("disabled", { mode: "boolean" }).default(false),
    skipConsent: integer("skipConsent", { mode: "boolean" }),
    enableEndSession: integer("enableEndSession", { mode: "boolean" }),
    subjectType: text("subjectType"),
    scopes: text("scopes"),
    clientCredentialsScopes: text("clientCredentialsScopes").default("[]"),
    userId: text("userId").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts"),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("softwareId"),
    softwareVersion: text("softwareVersion"),
    softwareStatement: text("softwareStatement"),
    redirectUris: text("redirectUris").notNull(),
    postLogoutRedirectUris: text("postLogoutRedirectUris", {
      mode: "json",
    }).$type<string[]>(),
    backchannelLogoutUri: text("backchannelLogoutUri"),
    backchannelLogoutSessionRequired: integer(
      "backchannelLogoutSessionRequired",
      { mode: "boolean" }
    ),
    tokenEndpointAuthMethod: text("tokenEndpointAuthMethod"),
    applicationType: text("applicationType"),
    jwks: text("jwks"),
    jwksUri: text("jwksUri"),
    grantTypes: text("grantTypes"),
    responseTypes: text("responseTypes"),
    requirePKCE: integer("requirePKCE", { mode: "boolean" }),
    dpopBoundAccessTokens: integer("dpopBoundAccessTokens", {
      mode: "boolean",
    }).default(false),
    referenceId: text("referenceId"),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
  },
  (t) => [index("oauthClient_userId").on(t.userId)]
);
export const oauthResource = sqliteTable("oauthResource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("accessTokenTtl"),
  refreshTokenTtl: integer("refreshTokenTtl"),
  signingAlgorithm: text("signingAlgorithm"),
  signingKeyId: text("signingKeyId"),
  allowedScopes: text("allowedScopes"),
  customClaims: text("customClaims", { mode: "json" }).$type<
    Record<string, unknown>
  >(),
  dpopBoundAccessTokensRequired: integer("dpopBoundAccessTokensRequired", {
    mode: "boolean",
  }).default(false),
  disabled: integer("disabled", { mode: "boolean" }).default(false),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }),
  policyVersion: integer("policyVersion").default(1),
  metadata: text("metadata"),
});
export const oauthClientResource = sqliteTable(
  "oauthClientResource",
  {
    id: text("id").primaryKey(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resourceId")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("oauthClientResource_clientId").on(t.clientId),
    index("oauthClientResource_resourceId").on(t.resourceId),
    uniqueIndex("oauthClientResource_unique_0").on(t.clientId, t.resourceId),
  ]
);
export const oauthRefreshToken = sqliteTable(
  "oauthRefreshToken",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("sessionId").references(() => authSession.id, {
      onDelete: "cascade",
    }),
    userId: text("userId")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    referenceId: text("referenceId"),
    authorizationCodeId: text("authorizationCodeId"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requestedUserInfoClaims", {
      mode: "json",
    }).$type<string[]>(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }),
    revoked: integer("revoked", { mode: "timestamp_ms" }),
    rotatedAt: integer("rotatedAt", { mode: "timestamp_ms" }),
    rotationReplayResponse: text("rotationReplayResponse"),
    rotationReplayExpiresAt: integer("rotationReplayExpiresAt", {
      mode: "timestamp_ms",
    }),
    authTime: integer("authTime", { mode: "timestamp_ms" }),
    confirmation: text("confirmation", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    index("oauthRefreshToken_clientId").on(t.clientId),
    index("oauthRefreshToken_sessionId").on(t.sessionId),
    index("oauthRefreshToken_userId").on(t.userId),
    index("oauthRefreshToken_authorizationCodeId").on(t.authorizationCodeId),
  ]
);
export const oauthAccessToken = sqliteTable(
  "oauthAccessToken",
  {
    id: text("id").primaryKey(),
    token: text("token").unique(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("sessionId").references(() => authSession.id, {
      onDelete: "cascade",
    }),
    userId: text("userId").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("referenceId"),
    authorizationCodeId: text("authorizationCodeId"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requestedUserInfoClaims", {
      mode: "json",
    }).$type<string[]>(),
    refreshId: text("refreshId").references(() => oauthRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }),
    revoked: integer("revoked", { mode: "timestamp_ms" }),
    confirmation: text("confirmation", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    index("oauthAccessToken_clientId").on(t.clientId),
    index("oauthAccessToken_sessionId").on(t.sessionId),
    index("oauthAccessToken_userId").on(t.userId),
    index("oauthAccessToken_authorizationCodeId").on(t.authorizationCodeId),
    index("oauthAccessToken_refreshId").on(t.refreshId),
  ]
);
export const oauthConsent = sqliteTable(
  "oauthConsent",
  {
    id: text("id").primaryKey(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    userId: text("userId").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    referenceId: text("referenceId"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requestedUserInfoClaims", {
      mode: "json",
    }).$type<string[]>(),
    scopes: text("scopes").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("oauthConsent_clientId").on(t.clientId),
    index("oauthConsent_userId").on(t.userId),
  ]
);
export const oauthClientAssertion = sqliteTable("oauthClientAssertion", {
  id: text("id").primaryKey(),
  expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
});
export const oauthAgents = sqliteTable(
  "oauth_agents",
  {
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("oauth_agents_subject").on(t.userId, t.clientId)]
);

export const feedbackAdmissions = sqliteTable(
  "feedback_admissions",
  {
    agent_id: text("agent_id").notNull(),
    created_at: integer("created_at").notNull(),
  },
  (t) => [
    index("feedback_admissions_agent").on(t.agent_id, t.created_at),
    index("feedback_admissions_time").on(t.created_at),
  ]
);
