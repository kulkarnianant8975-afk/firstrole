CREATE TABLE `students` (
	`owner` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	`visits` integer DEFAULT 1 NOT NULL,
	`notified_at` integer
);
--> statement-breakpoint
CREATE INDEX `students_first_seen` ON `students` (`first_seen`);--> statement-breakpoint
INSERT OR IGNORE INTO `students` (`owner`, `email`, `name`, `first_seen`, `last_seen`, `visits`, `notified_at`)
SELECT `owner`, lower(json_extract(`payload`, '$.alertEmail')), lower(json_extract(`payload`, '$.alertEmail')),
  `updated_at`, `updated_at`, 1, `updated_at`
FROM `preferences` WHERE json_extract(`payload`, '$.alertEmail') LIKE '%@%';
