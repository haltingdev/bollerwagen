CREATE TABLE `work_schedules` (
	`user_id` integer NOT NULL,
	`valid_from` text NOT NULL,
	`weekdays` text NOT NULL,
	PRIMARY KEY(`user_id`, `valid_from`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `leave_requests` ADD `start_half` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `leave_requests` ADD `end_half` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `leave_requests` ADD `created_by` integer REFERENCES users(id);