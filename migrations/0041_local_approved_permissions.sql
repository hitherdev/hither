ALTER TABLE `connections` ADD `approved_permissions` text;
--> statement-breakpoint
ALTER TABLE `connections` ADD `approved_folders` text DEFAULT '{"allow":[],"block":[]}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `connections` ADD `trust_revision` integer;
--> statement-breakpoint
ALTER TABLE `device_accounts` ADD `shareable_permissions` text;
--> statement-breakpoint
ALTER TABLE `device_accounts` ADD `shareable_mcp` text;
--> statement-breakpoint
ALTER TABLE `device_accounts` ADD `shareable_folders` text DEFAULT '{"allow":[],"block":[]}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `device_accounts` ADD `trust_revision` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `connections` SET `approved_permissions`=`permissions` WHERE `approved_at` IS NOT NULL;
--> statement-breakpoint
UPDATE `connections` SET `approved_folders`=json_object('allow', json((SELECT json_group_array(`device_folders`.`path`) FROM `connection_folders` JOIN `device_folders` ON `device_folders`.`id`=`connection_folders`.`folder_id` WHERE `connection_folders`.`connection_id`=`connections`.`id` AND `connection_folders`.`mode`='allow')), 'block', json((SELECT json_group_array(`device_folders`.`path`) FROM `connection_folders` JOIN `device_folders` ON `device_folders`.`id`=`connection_folders`.`folder_id` WHERE `connection_folders`.`connection_id`=`connections`.`id` AND `connection_folders`.`mode`='block'))) WHERE `approved_at` IS NOT NULL;
