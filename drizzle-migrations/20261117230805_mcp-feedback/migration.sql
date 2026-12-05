CREATE TABLE `feedback_admissions` (
	`agent_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `agents` ADD `client_version` text;--> statement-breakpoint
CREATE INDEX `feedback_admissions_agent` ON `feedback_admissions` (`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `feedback_admissions_time` ON `feedback_admissions` (`created_at`);