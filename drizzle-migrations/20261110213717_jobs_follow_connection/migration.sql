ALTER TABLE `bulk_transfers` DROP COLUMN `credential_hash`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `credential_hash`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `credential_access_hash`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `credential_resource`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `credential_connection_id`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `credential_expires_at`;--> statement-breakpoint
ALTER TABLE `offline_jobs` DROP COLUMN `grant_expires_at`;