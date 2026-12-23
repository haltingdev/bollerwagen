ALTER TABLE `files` ADD `encrypted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `files` ADD `extracted_text` text;--> statement-breakpoint
ALTER TABLE `users` ADD `deactivated_at` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `child_id` integer REFERENCES children(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `documents` ADD `person_id` integer REFERENCES users(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `documents` ADD `type_key` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `guardian_visible` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `sensitive` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `documents_child_idx` ON `documents` (`child_id`);--> statement-breakpoint
CREATE INDEX `documents_person_idx` ON `documents` (`person_id`);