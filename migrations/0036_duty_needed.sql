ALTER TABLE `duty_assignments` ADD `confirmed_at` text;--> statement-breakpoint
ALTER TABLE `duty_slots` ADD `needed_at` text;--> statement-breakpoint
ALTER TABLE `duty_slots` ADD `needed_by` integer;