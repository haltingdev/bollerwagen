CREATE TABLE `holiday_exclusions` (
	`date` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `holidays` ADD `source` text DEFAULT 'manual' NOT NULL;