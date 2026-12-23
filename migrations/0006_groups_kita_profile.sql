CREATE TABLE `groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT 'brand' NOT NULL,
	`age_range` text,
	`capacity` integer,
	`description` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `groups_name_unique` ON `groups` (`name`);--> statement-breakpoint
CREATE TABLE `kita_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`association_name` text,
	`register_number` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`phone` text,
	`email` text,
	`website` text,
	`opening_hours` text,
	`iban` text
);
--> statement-breakpoint
CREATE TABLE `staff_groups` (
	`user_id` integer NOT NULL,
	`group_id` integer NOT NULL,
	`kind` text DEFAULT 'stamm' NOT NULL,
	`valid_from` text,
	`valid_to` text,
	PRIMARY KEY(`user_id`, `group_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `child_groups` (
	`child_id` integer NOT NULL,
	`valid_from` text NOT NULL,
	`group_id` integer NOT NULL,
	`valid_to` text,
	PRIMARY KEY(`child_id`, `valid_from`),
	FOREIGN KEY (`child_id`) REFERENCES `children`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `roster_shifts` ADD `group_id` integer REFERENCES groups(id);--> statement-breakpoint
ALTER TABLE `roster_template` ADD `group_id` integer REFERENCES groups(id);