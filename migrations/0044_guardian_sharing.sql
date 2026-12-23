CREATE TABLE `guardian_sharing` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`shares` integer DEFAULT false NOT NULL,
	`changed_at` text,
	`blocked_at` text,
	`blocked_by` integer,
	`block_note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blocked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `pickup_persons` ADD `created_by` integer REFERENCES users(id);