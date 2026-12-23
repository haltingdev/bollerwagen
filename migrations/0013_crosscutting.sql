CREATE TABLE `audience_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`audience_id` integer NOT NULL,
	`kind` text NOT NULL,
	`role_key` text,
	`group_id` integer,
	`user_id` integer,
	FOREIGN KEY (`audience_id`) REFERENCES `audiences`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audience_rules_audience_idx` ON `audience_rules` (`audience_id`);--> statement-breakpoint
CREATE TABLE `audiences` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`actor_id` integer,
	`actor_name` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text,
	`subject_id` integer,
	`summary` text NOT NULL,
	`changes` text
);
--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE TABLE `comments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer NOT NULL,
	`parent_id` integer,
	`author_id` integer,
	`body` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`edited_at` text,
	`deleted_at` text,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `comments_subject_idx` ON `comments` (`subject_id`);--> statement-breakpoint
CREATE TABLE `mail_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`to_address` text NOT NULL,
	`from_name` text,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`sent_at` text,
	`last_error` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mail_outbox_pending_idx` ON `mail_outbox` (`sent_at`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `notification_preferences` (
	`user_id` integer NOT NULL,
	`category` text NOT NULL,
	`email` integer NOT NULL,
	PRIMARY KEY(`user_id`, `category`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`category` text NOT NULL,
	`kind` text NOT NULL,
	`subject_id` integer,
	`title` text NOT NULL,
	`body` text,
	`link` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`read_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `notifications_user_idx` ON `notifications` (`user_id`,`read_at`);--> statement-breakpoint
CREATE TABLE `reminders` (
	`subject_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`due_at` text NOT NULL,
	`sent_at` text NOT NULL,
	PRIMARY KEY(`subject_id`, `user_id`, `kind`, `due_at`),
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `subject_watchers` (
	`subject_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`reason` text NOT NULL,
	`muted` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`subject_id`, `user_id`),
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `subjects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `events` ADD `audience_id` integer REFERENCES audiences(id);--> statement-breakpoint
ALTER TABLE `events` ADD `subject_id` integer REFERENCES subjects(id);--> statement-breakpoint
-- Existing events: one subject per event (the tables are empty → same ids as the event)
INSERT INTO `subjects` (`id`, `type`) SELECT `id`, 'event' FROM `events`;--> statement-breakpoint
UPDATE `events` SET `subject_id` = `id`;--> statement-breakpoint
-- Audience from the list of roles + groups (so far: role AND group; the team saw all events of groups)
INSERT INTO `audiences` (`id`) SELECT `id` FROM `events` WHERE `is_private` = 0 AND (`audience_roles` != '' OR EXISTS (SELECT 1 FROM `event_groups` g WHERE g.`event_id` = `events`.`id`));--> statement-breakpoint
UPDATE `events` SET `audience_id` = `id` WHERE `id` IN (SELECT `id` FROM `audiences`);--> statement-breakpoint
INSERT INTO `audience_rules` (`audience_id`, `kind`, `role_key`)
  SELECT e.`id`, 'rolle', r.`key` FROM `events` e JOIN `roles` r ON (',' || e.`audience_roles` || ',') LIKE ('%,' || r.`key` || ',%')
  WHERE e.`audience_id` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `event_groups` g WHERE g.`event_id` = e.`id`);--> statement-breakpoint
INSERT INTO `audience_rules` (`audience_id`, `kind`, `role_key`)
  SELECT e.`id`, 'rolle', r.`key` FROM `events` e JOIN `roles` r ON r.`key` IN ('mitarbeiter', 'leitung')
    AND ((e.`audience_roles` = '' AND r.`key` = 'mitarbeiter') OR (',' || e.`audience_roles` || ',') LIKE ('%,' || r.`key` || ',%'))
  WHERE e.`audience_id` IS NOT NULL AND EXISTS (SELECT 1 FROM `event_groups` g WHERE g.`event_id` = e.`id`);--> statement-breakpoint
INSERT INTO `audience_rules` (`audience_id`, `kind`, `group_id`)
  SELECT e.`id`, 'gruppe_familien', g.`group_id` FROM `events` e JOIN `event_groups` g ON g.`event_id` = e.`id`
  WHERE e.`audience_id` IS NOT NULL AND (e.`audience_roles` = '' OR (',' || e.`audience_roles` || ',') LIKE '%,erziehungsberechtigt,%');--> statement-breakpoint
-- Creators and those taking part watch their event
INSERT OR IGNORE INTO `subject_watchers` (`subject_id`, `user_id`, `reason`) SELECT `id`, `created_by`, 'autor' FROM `events` WHERE `created_by` IS NOT NULL;--> statement-breakpoint
INSERT OR IGNORE INTO `subject_watchers` (`subject_id`, `user_id`, `reason`) SELECT `event_id`, `user_id`, 'beteiligt' FROM `event_participants`;--> statement-breakpoint
-- When an event is deleted, its subject (with comments and watchers) and its audience go with it
CREATE TRIGGER `events_cleanup` AFTER DELETE ON `events` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
  DELETE FROM `audiences` WHERE `id` = OLD.`audience_id`;
END;
