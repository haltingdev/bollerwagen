CREATE TABLE `child_guardians` (
	`child_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`relation` text,
	PRIMARY KEY(`child_id`, `user_id`),
	FOREIGN KEY (`child_id`) REFERENCES `children`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `children` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`birth_date` text,
	`group_name` text,
	`start_date` text,
	`end_date` text,
	`care_hours` real,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `memberships` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`member_number` text,
	`type` text DEFAULT 'ordentlich' NOT NULL,
	`joined_at` text,
	`left_at` text,
	`notes` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_member_number_unique` ON `memberships` (`member_number`);--> statement-breakpoint
CREATE TABLE `person_profiles` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`phone` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`notes` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
