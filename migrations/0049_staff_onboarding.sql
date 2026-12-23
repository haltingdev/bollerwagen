CREATE TABLE `staff_onboarding_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`title` text NOT NULL,
	`hint` text,
	`responsible` text DEFAULT 'leitung' NOT NULL,
	`due_date` text,
	`position` integer DEFAULT 0 NOT NULL,
	`note` text,
	`done_at` text,
	`done_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`done_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `staff_onboarding_user_idx` ON `staff_onboarding_items` (`user_id`);