CREATE TABLE `event_tags` (
	`event_id` integer NOT NULL,
	`tag` text NOT NULL,
	PRIMARY KEY(`event_id`, `tag`),
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `event_tags_tag_idx` ON `event_tags` (`tag`);--> statement-breakpoint
-- The former kind "ausflug" becomes the tag "Ausflug"
INSERT OR IGNORE INTO `event_tags` (`event_id`, `tag`) SELECT `id`, 'Ausflug' FROM `events` WHERE `kind` = 'ausflug';--> statement-breakpoint
UPDATE `events` SET `kind` = 'termin' WHERE `kind` = 'ausflug';
