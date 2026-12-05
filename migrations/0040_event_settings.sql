ALTER TABLE `agents` ADD `event_webhooks_json` text;
--> statement-breakpoint
ALTER TABLE `devices` ADD `notify_agents` integer DEFAULT true NOT NULL;