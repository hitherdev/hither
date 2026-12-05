ALTER TABLE devices ADD COLUMN protocol INTEGER NOT NULL DEFAULT 1;
CREATE TABLE device_accounts (
 device_id TEXT PRIMARY KEY REFERENCES devices(id),
 account_id TEXT NOT NULL REFERENCES auth_user(id),
 operations TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX device_accounts_owner ON device_accounts(account_id);
CREATE TABLE device_enrollments (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES auth_user(id),
 code_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
 used_at INTEGER, device_id TEXT REFERENCES devices(id)
);
CREATE TABLE account_agents (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES auth_user(id),
 user_id TEXT NOT NULL UNIQUE REFERENCES users(id), name TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX account_agents_owner ON account_agents(account_id);
CREATE TABLE device_folders (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
 name TEXT NOT NULL, path TEXT NOT NULL, UNIQUE(device_id,path)
);
CREATE TABLE grant_permissions (
 grant_id TEXT PRIMARY KEY REFERENCES grants(id), operations TEXT NOT NULL,
 file_mode TEXT NOT NULL DEFAULT 'all' CHECK(file_mode IN ('all','selected'))
);
CREATE TABLE grant_folders (
 grant_id TEXT NOT NULL REFERENCES grants(id), folder_id TEXT NOT NULL REFERENCES device_folders(id),
 mode TEXT NOT NULL CHECK(mode IN ('allow','block')), PRIMARY KEY(grant_id,folder_id)
);
ALTER TABLE bulk_transfers ADD COLUMN policy_hash TEXT;
