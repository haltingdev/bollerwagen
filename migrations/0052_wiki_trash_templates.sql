ALTER TABLE `wiki_pages` ADD `is_template` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `wiki_pages` ADD `deleted_at` text;--> statement-breakpoint
ALTER TABLE `wiki_pages` ADD `deleted_by` integer REFERENCES users(id) ON DELETE set null;