CREATE TABLE `search_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`query_key` text NOT NULL,
	`kind` text NOT NULL,
	`query` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `search_log_kind_created` ON `search_log` (`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `search_log_query_created` ON `search_log` (`query_key`,`created_at`);