CREATE TABLE `feed_posts` (
	`url` text PRIMARY KEY NOT NULL,
	`feed` text NOT NULL,
	`seen_at` integer NOT NULL,
	`result` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `feed_posts_feed_seen` ON `feed_posts` (`feed`,`seen_at`);