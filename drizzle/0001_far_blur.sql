CREATE INDEX `jobs_status_checked` ON `jobs` (`status`,`checked_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_run_per_owner` ON `runs` (`owner`) WHERE "runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX `runs_owner_created` ON `runs` (`owner`,`created_at`);--> statement-breakpoint
CREATE INDEX `saved_owner` ON `saved` (`owner`);