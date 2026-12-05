CREATE TABLE `feedback_admissions` (
	`agent_id` text NOT NULL,
	`created_at` integer NOT NULL
);
ALTER TABLE `agents` ADD `client_version` text;
CREATE INDEX `feedback_admissions_agent` ON `feedback_admissions` (`agent_id`,`created_at`);
CREATE INDEX `feedback_admissions_time` ON `feedback_admissions` (`created_at`);