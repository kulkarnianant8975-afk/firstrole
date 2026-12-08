CREATE TABLE `agent_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`cycle` integer NOT NULL,
	`step` text NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `agent_log_created` ON `agent_log` (`created_at`);