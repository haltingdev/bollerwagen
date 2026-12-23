CREATE TABLE `planning_scenarios` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`changes` text DEFAULT '[]' NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `staff_planning` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`category` text NOT NULL,
	`share_pct` integer DEFAULT 100 NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `children` ADD `care_scope` text;--> statement-breakpoint
ALTER TABLE `children` ADD `staffing_flags` text DEFAULT '[]' NOT NULL;