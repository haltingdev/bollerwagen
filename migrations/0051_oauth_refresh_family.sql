ALTER TABLE `oauth_grants` ADD `refresh_family_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_grants_refresh_family_hash_unique` ON `oauth_grants` (`refresh_family_hash`);