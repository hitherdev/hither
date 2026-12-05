-- Terminal mode and local MCP server limits per connection, and the
-- permissions a person chose before the computer finished connecting.
ALTER TABLE grant_permissions ADD COLUMN shell_mode TEXT NOT NULL DEFAULT 'sandboxed' CHECK (shell_mode IN ('sandboxed', 'full'));
ALTER TABLE grant_permissions ADD COLUMN mcp_servers TEXT;
ALTER TABLE pairings ADD COLUMN operations TEXT;
ALTER TABLE pairings ADD COLUMN shell_mode TEXT CHECK (shell_mode IN ('sandboxed', 'full'));
