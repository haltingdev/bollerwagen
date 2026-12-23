CREATE TABLE `families` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `family_children` (
	`family_id` integer NOT NULL,
	`child_id` integer NOT NULL,
	PRIMARY KEY(`family_id`, `child_id`),
	FOREIGN KEY (`family_id`) REFERENCES `families`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_id`) REFERENCES `children`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `family_members` (
	`family_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`primary_contact` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`family_id`, `user_id`),
	FOREIGN KEY (`family_id`) REFERENCES `families`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `duty_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slot_id` integer NOT NULL,
	`family_id` integer NOT NULL,
	`user_id` integer,
	`status` text DEFAULT 'geplant' NOT NULL,
	`minutes` integer,
	`assigned_by` integer,
	`offered_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`slot_id`) REFERENCES `duty_slots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`family_id`) REFERENCES `families`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `duty_assignments_slot_family_idx` ON `duty_assignments` (`slot_id`,`family_id`);--> statement-breakpoint
CREATE INDEX `duty_assignments_family_idx` ON `duty_assignments` (`family_id`);--> statement-breakpoint
CREATE TABLE `duty_hours` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`family_id` integer NOT NULL,
	`date` text NOT NULL,
	`minutes` integer NOT NULL,
	`note` text NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `families`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `duty_hours_family_idx` ON `duty_hours` (`family_id`,`date`);--> statement-breakpoint
CREATE TABLE `duty_obligations` (
	`family_id` integer NOT NULL,
	`kita_year` integer NOT NULL,
	`hours` real NOT NULL,
	`note` text,
	PRIMARY KEY(`family_id`, `kita_year`),
	FOREIGN KEY (`family_id`) REFERENCES `families`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `duty_series` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type_id` integer NOT NULL,
	`weekday` integer NOT NULL,
	`interval_weeks` integer DEFAULT 1 NOT NULL,
	`start_time` text,
	`end_time` text,
	`minutes` integer NOT NULL,
	`capacity` integer NOT NULL,
	`group_id` integer,
	`valid_from` text NOT NULL,
	`valid_to` text,
	`skip_closed` integer DEFAULT true NOT NULL,
	`note` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`type_id`) REFERENCES `duty_types`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `duty_slots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer,
	`type_id` integer NOT NULL,
	`series_id` integer,
	`date` text NOT NULL,
	`start_time` text,
	`end_time` text,
	`minutes` integer NOT NULL,
	`capacity` integer NOT NULL,
	`group_id` integer,
	`note` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`type_id`) REFERENCES `duty_types`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`series_id`) REFERENCES `duty_series`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `duty_slots_date_idx` ON `duty_slots` (`date`);--> statement-breakpoint
CREATE UNIQUE INDEX `duty_slots_series_date_idx` ON `duty_slots` (`series_id`,`date`);--> statement-breakpoint
CREATE TABLE `duty_types` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`default_minutes` integer DEFAULT 120 NOT NULL,
	`capacity` integer DEFAULT 1 NOT NULL,
	`shows_in_roster` integer DEFAULT false NOT NULL,
	`counts_hours` integer DEFAULT true NOT NULL,
	`archived_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE `audience_rules` ADD `family_id` integer;--> statement-breakpoint
-- Duty slot deleted → delete its subject (comments, watchers) with it
CREATE TRIGGER `duty_slots_cleanup` AFTER DELETE ON `duty_slots` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
END;
