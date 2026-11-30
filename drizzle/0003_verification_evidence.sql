CREATE TABLE `job_decisions` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`status` text NOT NULL,
	`evidence_hash` text,
	`reason` text,
	`reviewer` text,
	`checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `job_decisions_job_checked` ON `job_decisions` (`job_id`,`checked_at`);--> statement-breakpoint
CREATE TABLE `job_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`source_url` text NOT NULL,
	`source_kind` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `job_sources_job` ON `job_sources` (`job_id`);
--> statement-breakpoint
CREATE TRIGGER jobs_decision_insert AFTER INSERT ON jobs
WHEN json_extract(new.payload, '$.official') = 1
BEGIN
  INSERT INTO job_decisions (job_id,status,evidence_hash,reason,reviewer,checked_at)
  VALUES (new.id,new.status,json_extract(new.payload,'$.hash'),json_extract(new.payload,'$.reason'),
    json_extract(new.payload,'$.reviewedBy'),new.checked_at);
END;
--> statement-breakpoint
CREATE TRIGGER jobs_decision_update AFTER UPDATE ON jobs
WHEN json_extract(new.payload, '$.official') = 1 AND (
  old.status <> new.status
  OR json_extract(old.payload,'$.hash') IS NOT json_extract(new.payload,'$.hash')
  OR json_extract(old.payload,'$.reason') IS NOT json_extract(new.payload,'$.reason')
  OR json_extract(old.payload,'$.reviewedBy') IS NOT json_extract(new.payload,'$.reviewedBy')
)
BEGIN
  INSERT INTO job_decisions (job_id,status,evidence_hash,reason,reviewer,checked_at)
  VALUES (new.id,new.status,json_extract(new.payload,'$.hash'),json_extract(new.payload,'$.reason'),
    json_extract(new.payload,'$.reviewedBy'),new.checked_at);
END;
--> statement-breakpoint
INSERT INTO job_decisions (job_id,status,evidence_hash,reason,reviewer,checked_at)
SELECT id,status,json_extract(payload,'$.hash'),json_extract(payload,'$.reason'),
  json_extract(payload,'$.reviewedBy'),checked_at
FROM jobs WHERE json_extract(payload,'$.official') = 1;
