-- Turn the free-text groups of the children into real groups (M2).
-- Spaces at the edges are ignored; equal names become one group.
INSERT OR IGNORE INTO `groups` (`name`)
  SELECT DISTINCT trim(`group_name`) FROM `children`
  WHERE `group_name` IS NOT NULL AND trim(`group_name`) <> '';--> statement-breakpoint
-- Colours in turn, so that groups can be told apart
UPDATE `groups` SET `color` = CASE (`id` % 7)
  WHEN 1 THEN 'sky' WHEN 2 THEN 'amber' WHEN 3 THEN 'rose' WHEN 4 THEN 'violet'
  WHEN 5 THEN 'emerald' WHEN 6 THEN 'orange' ELSE 'brand' END,
  `sort_order` = `id`;--> statement-breakpoint
-- Membership from the start of care (otherwise from today)
INSERT INTO `child_groups` (`child_id`, `valid_from`, `group_id`)
  SELECT c.`id`, COALESCE(c.`start_date`, date('now')), g.`id`
  FROM `children` c JOIN `groups` g ON g.`name` = trim(c.`group_name`)
  WHERE c.`group_name` IS NOT NULL AND trim(c.`group_name`) <> '';--> statement-breakpoint
-- Create the profile of the kita with a placeholder name (kept up in the settings of the kita)
INSERT OR IGNORE INTO `kita_profile` (`id`, `name`) VALUES (1, 'Kita');
