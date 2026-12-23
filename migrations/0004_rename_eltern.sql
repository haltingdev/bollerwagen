-- The role "eltern" is now called "erziehungsberechtigt"; assignments and the setting move with it
INSERT OR IGNORE INTO `roles` (`key`, `label`) VALUES ('erziehungsberechtigt', 'Erziehungsberechtigte');--> statement-breakpoint
UPDATE OR IGNORE `user_roles` SET `role_key` = 'erziehungsberechtigt' WHERE `role_key` = 'eltern';--> statement-breakpoint
DELETE FROM `roles` WHERE `key` = 'eltern';--> statement-breakpoint
UPDATE `app_settings` SET `key` = 'rosterVisibleToGuardians' WHERE `key` = 'rosterVisibleToParents';
