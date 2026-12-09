CREATE TABLE `company_names` (
	`key` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`status` text NOT NULL,
	`website` text,
	`tried_at` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `company_names_status` ON `company_names` (`status`,`last_seen_at`);