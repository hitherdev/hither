-- Existing codes and access credentials retain their original expiry and scope.
ALTER TABLE mcp_oauth_requests ADD COLUMN client_name TEXT NOT NULL DEFAULT 'MCP client';
ALTER TABLE mcp_oauth_requests ADD COLUMN connection_id TEXT REFERENCES mcp_oauth_connections(id);
CREATE TABLE mcp_oauth_clients (
  id TEXT PRIMARY KEY,
  metadata TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE mcp_oauth_connections (
  id TEXT PRIMARY KEY,
  anchor_token_id TEXT NOT NULL UNIQUE REFERENCES agent_tokens(id),
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);
ALTER TABLE mcp_oauth_tokens ADD COLUMN connection_id TEXT REFERENCES mcp_oauth_connections(id);
CREATE TABLE mcp_oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mcp_oauth_connections(id),
  used_at INTEGER
);
CREATE INDEX mcp_oauth_refresh_connection ON mcp_oauth_refresh_tokens(connection_id);
CREATE TABLE mcp_oauth_account_clients (
  account_id TEXT NOT NULL REFERENCES auth_user(id),
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(account_id,client_id)
);
-- Keep internal renewable credentials out of the human credential inventory,
-- even after their expired OAuth wrapper has been cleaned up.
ALTER TABLE agent_tokens ADD COLUMN oauth_connection_id TEXT REFERENCES mcp_oauth_connections(id);
