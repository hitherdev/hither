CREATE TABLE mcp_oauth_requests (
  id_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL,
  challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  token_id TEXT REFERENCES agent_tokens(id),
  code_hash TEXT UNIQUE
);
CREATE TABLE mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES agent_tokens(id),
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX mcp_oauth_requests_expiry ON mcp_oauth_requests(expires_at);
CREATE INDEX mcp_oauth_tokens_expiry ON mcp_oauth_tokens(expires_at);
