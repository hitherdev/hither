ALTER TABLE `bulk_transfers` DROP COLUMN `credential_hash`;
ALTER TABLE `offline_jobs` DROP COLUMN `credential_hash`;
ALTER TABLE `offline_jobs` DROP COLUMN `credential_access_hash`;
ALTER TABLE `offline_jobs` DROP COLUMN `credential_resource`;
ALTER TABLE `offline_jobs` DROP COLUMN `credential_connection_id`;
ALTER TABLE `offline_jobs` DROP COLUMN `credential_expires_at`;
ALTER TABLE `offline_jobs` DROP COLUMN `grant_expires_at`;