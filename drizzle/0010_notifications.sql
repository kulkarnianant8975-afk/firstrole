CREATE TABLE `notices` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`author` text NOT NULL,
	`track` text,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`link` text,
	`recipients` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`link` text,
	`created_at` integer NOT NULL,
	`read_at` integer,
	`pushed_at` integer
);
--> statement-breakpoint
CREATE INDEX `notifications_owner_created` ON `notifications` (`owner`,`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_unpushed` ON `notifications` (`pushed_at`,`created_at`);--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_sent_at` integer
);
--> statement-breakpoint
CREATE INDEX `push_subscriptions_owner` ON `push_subscriptions` (`owner`);--> statement-breakpoint
ALTER TABLE `students` ADD `notify` text;