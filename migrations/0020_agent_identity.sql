CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  account_id TEXT REFERENCES auth_user(id),
  kind TEXT NOT NULL CHECK(kind IN ('account','anonymous_oauth','anonymous_static')),
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'connection',
  client_name TEXT,
  last_seen_at INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at_ms INTEGER NOT NULL,
  expires_at INTEGER,
  idle_since INTEGER,
  revoked_at INTEGER,
  CHECK((kind='account' AND account_id IS NOT NULL) OR (kind!='account' AND account_id IS NULL))
);
CREATE INDEX agents_account ON agents(account_id);
INSERT INTO agents(id,user_id,account_id,kind,name,source,client_name,last_seen_at,created_at,created_at_ms)
SELECT id,user_id,account_id,'account',name,source,client_name,last_seen_at,created_at,
       CAST(strftime('%s',created_at) AS INTEGER)*1000 FROM account_agents;
INSERT OR IGNORE INTO agents(id,user_id,account_id,kind,name,created_at_ms,expires_at)
SELECT u.id,u.id,o.account_id,CASE WHEN o.account_id IS NULL THEN 'anonymous_static' ELSE 'account' END,
       COALESCE((SELECT agent_name FROM connection_requests WHERE user_id=u.id LIMIT 1),a.name),
       CAST(strftime('%s',u.created_at) AS INTEGER)*1000,
       CASE WHEN o.account_id IS NULL THEN 0 ELSE NULL END
FROM users u JOIN apps a ON a.id=u.app_id LEFT JOIN app_user_accounts o ON o.app_user_id=u.id;

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT REFERENCES devices(id),
  status TEXT NOT NULL CHECK(status IN ('pending','active','ended')),
  ended_reason TEXT CHECK(ended_reason IN ('cancelled','denied','revoked','expired','computer_removed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at_ms INTEGER NOT NULL,
  approved_at INTEGER,
  ended_at INTEGER,
  expires_at INTEGER,
  requested_expires_at INTEGER,
  setup_key_hash TEXT UNIQUE,
  pairing_code_hash TEXT UNIQUE,
  pairing_inspected_at INTEGER,
  pairing_used_at INTEGER,
  requested_operations TEXT NOT NULL,
  operations TEXT NOT NULL,
  file_mode TEXT NOT NULL DEFAULT 'all' CHECK(file_mode IN ('all','selected')),
  shell_mode TEXT NOT NULL DEFAULT 'sandboxed' CHECK(shell_mode IN ('sandboxed','full')),
  mcp_servers TEXT,
  scope TEXT NOT NULL DEFAULT 'full_user',
  CHECK(status!='active' OR (device_id IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK((status='ended' AND ended_reason IS NOT NULL AND ended_at IS NOT NULL) OR
        (status!='ended' AND ended_reason IS NULL AND ended_at IS NULL)),
  CHECK(status!='pending' OR (device_id IS NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX connections_active_computer ON connections(user_id,device_id) WHERE status='active';
CREATE INDEX connections_agent_status ON connections(user_id,status);
CREATE INDEX connections_device_status ON connections(device_id,status);
CREATE INDEX connections_expiry ON connections(status,expires_at);
INSERT INTO connections(id,app_id,user_id,device_id,status,ended_reason,created_at,created_at_ms,
 approved_at,ended_at,expires_at,requested_expires_at,requested_operations,operations,file_mode,shell_mode,mcp_servers,scope)
SELECT g.id,g.app_id,g.user_id,g.device_id,
 CASE WHEN d.paused=1 OR g.revoked_at IS NOT NULL OR g.expires_at IS NOT NULL THEN 'ended' ELSE 'active' END,
 CASE WHEN d.paused=1 THEN 'computer_removed' WHEN g.revoked_at IS NOT NULL THEN 'revoked'
      WHEN g.expires_at<=unixepoch('subsec')*1000 THEN 'expired' WHEN g.expires_at IS NOT NULL THEN 'revoked' ELSE NULL END,
 g.created_at,CAST(strftime('%s',g.created_at) AS INTEGER)*1000,
 CAST(strftime('%s',g.created_at) AS INTEGER)*1000,
 CASE WHEN d.paused=1 OR g.revoked_at IS NOT NULL OR g.expires_at IS NOT NULL THEN unixepoch('subsec')*1000 ELSE NULL END,
 g.expires_at,g.expires_at,
 COALESCE(p.operations,CASE WHEN g.scope='console' THEN '[]' ELSE '["shell.start","shell.read","shell.write","shell.status","shell.kill","shell.list","files.read","files.list","files.stat","files.search","files.write","files.edit","shell.exec","transfer.start","transfer.chunk","transfer.finish","transfer.pull","bulk.export","bulk.upload","bulk.import","bulk.status","bulk.cancel","browser.call"]' END),
 COALESCE(p.operations,CASE WHEN g.scope='console' THEN '[]' ELSE '["shell.start","shell.read","shell.write","shell.status","shell.kill","shell.list","files.read","files.list","files.stat","files.search","files.write","files.edit","shell.exec","transfer.start","transfer.chunk","transfer.finish","transfer.pull","bulk.export","bulk.upload","bulk.import","bulk.status","bulk.cancel","browser.call"]' END),
 COALESCE(p.file_mode,'all'),COALESCE(p.shell_mode,'sandboxed'),p.mcp_servers,g.scope
FROM grants g JOIN devices d ON d.id=g.device_id LEFT JOIN grant_permissions p ON p.grant_id=g.id;
INSERT INTO connections(id,app_id,user_id,device_id,status,ended_reason,created_at_ms,ended_at,
 expires_at,requested_expires_at,setup_key_hash,pairing_code_hash,pairing_inspected_at,pairing_used_at,
 requested_operations,operations,shell_mode)
SELECT r.id,r.app_id,r.user_id,p.device_id,'ended',
 CASE WHEN r.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.expires_at=0 THEN 'denied'
      WHEN MIN(r.expires_at,r.access_expires_at)<=unixepoch('subsec')*1000 THEN 'expired' ELSE 'revoked' END,
 r.created_at,unixepoch('subsec')*1000,r.expires_at,
 CASE WHEN r.access_expires_at=9007199254740991 THEN NULL ELSE r.access_expires_at END,
 r.human_hash,p.code_hash,p.used_at,p.used_at,r.operations,COALESCE(p.operations,r.operations),COALESCE(p.shell_mode,'sandboxed')
FROM connection_requests r JOIN pairings p ON p.id=r.pairing_id
WHERE NOT EXISTS (SELECT 1 FROM grants g WHERE g.app_id=r.app_id AND g.user_id=r.user_id AND g.device_id=p.device_id);
CREATE TABLE connection_folders (
  connection_id TEXT NOT NULL REFERENCES connections(id),
  folder_id TEXT NOT NULL REFERENCES device_folders(id),
  mode TEXT NOT NULL CHECK(mode IN ('allow','block')),
  PRIMARY KEY(connection_id,folder_id)
);
INSERT INTO connection_folders SELECT grant_id,folder_id,mode FROM grant_folders;

UPDATE agent_tokens SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP)
WHERE oauth_connection_id IS NULL AND id NOT IN (SELECT anchor_token_id FROM mcp_oauth_connections);
