-- A saved MCP connection lasts until manually disconnected. Computer grants
-- and short-lived executable credentials keep their own deadlines.
UPDATE mcp_oauth_connections SET expires_at = NULL WHERE revoked_at IS NULL;
