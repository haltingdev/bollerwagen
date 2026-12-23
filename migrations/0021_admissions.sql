CREATE TABLE `application_appointments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`application_id` integer NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`start_time` text NOT NULL,
	`end_time` text,
	`group_id` integer,
	`location` text,
	`note` text,
	`status` text DEFAULT 'vorgeschlagen' NOT NULL,
	`family_note` text,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`responded_at` text,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `application_appointments_date_idx` ON `application_appointments` (`date`);--> statement-breakpoint
CREATE TABLE `application_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`application_id` integer NOT NULL,
	`kind` text NOT NULL,
	`from_status` text,
	`to_status` text,
	`note` text,
	`by_user_id` integer,
	`at` text NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `application_events_app_idx` ON `application_events` (`application_id`);--> statement-breakpoint
CREATE TABLE `applications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer,
	`token_hash` text NOT NULL,
	`status` text DEFAULT 'eingegangen' NOT NULL,
	`child_first_name` text NOT NULL,
	`child_last_name` text NOT NULL,
	`child_birth_date` text,
	`desired_start` text NOT NULL,
	`care_hours` real,
	`group_wish_id` integer,
	`contact_name` text NOT NULL,
	`contact_email` text NOT NULL,
	`contact_phone` text,
	`second_name` text,
	`second_email` text,
	`second_phone` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`sibling_in_kita` integer DEFAULT false NOT NULL,
	`association` integer DEFAULT false NOT NULL,
	`motivation` text,
	`involvement` text,
	`questions` text,
	`consent_at` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text,
	`child_id` integer,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`group_wish_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `applications_token_hash_unique` ON `applications` (`token_hash`);--> statement-breakpoint
CREATE INDEX `applications_status_idx` ON `applications` (`status`);--> statement-breakpoint
CREATE INDEX `applications_start_idx` ON `applications` (`desired_start`);--> statement-breakpoint
CREATE TRIGGER `applications_cleanup` AFTER DELETE ON `applications` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
END;
