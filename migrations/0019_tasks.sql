CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'aktiv' NOT NULL,
	`audience_id` integer,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`audience_id`) REFERENCES `audiences`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `task_assignees` (
	`task_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`assigned_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`task_id`, `user_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `task_purchases` (
	`task_id` integer PRIMARY KEY NOT NULL,
	`estimated_cost` real,
	`actual_cost` real,
	`approval` text DEFAULT 'offen' NOT NULL,
	`approval_note` text,
	`approved_by` integer,
	`approved_at` text,
	`purchase_status` text DEFAULT 'offen' NOT NULL,
	`link` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer,
	`project_id` integer,
	`title` text NOT NULL,
	`description` text,
	`category` text DEFAULT 'sonstiges' NOT NULL,
	`priority` text DEFAULT 'normal' NOT NULL,
	`status` text DEFAULT 'offen' NOT NULL,
	`sort_order` real DEFAULT 0 NOT NULL,
	`due_date` text,
	`group_id` integer,
	`room` text,
	`help_wanted` integer DEFAULT false NOT NULL,
	`audience_id` integer,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`completed_at` text,
	`completed_by` integer,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`audience_id`) REFERENCES `audiences`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`completed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `tasks_status_idx` ON `tasks` (`status`,`sort_order`);--> statement-breakpoint
CREATE INDEX `tasks_project_idx` ON `tasks` (`project_id`);--> statement-breakpoint
ALTER TABLE `duty_hours` ADD `task_id` integer;--> statement-breakpoint
CREATE TRIGGER `tasks_cleanup` AFTER DELETE ON `tasks` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
  DELETE FROM `audiences` WHERE `id` = OLD.`audience_id`;
END;--> statement-breakpoint
CREATE TRIGGER `projects_cleanup` AFTER DELETE ON `projects` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
  DELETE FROM `audiences` WHERE `id` = OLD.`audience_id`;
END;
