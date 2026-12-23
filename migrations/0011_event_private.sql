ALTER TABLE `events` ADD `is_private` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- The former kind "gespraech" becomes: visible only to those taking part + the tag "Mitarbeitergespräch"
UPDATE `events` SET `is_private` = 1 WHERE `kind` = 'gespraech';--> statement-breakpoint
INSERT OR IGNORE INTO `event_tags` (`event_id`, `tag`) SELECT `id`, 'Mitarbeitergespräch' FROM `events` WHERE `kind` = 'gespraech';
