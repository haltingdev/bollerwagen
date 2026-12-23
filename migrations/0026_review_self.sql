ALTER TABLE `review_questions` ADD `self_text` text;--> statement-breakpoint
ALTER TABLE `review_requests` ADD `is_self` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `reviews` ADD `with_self` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Was gelingt dir in deiner Arbeit besonders gut?' WHERE `text` = 'Was schätzt du an der Zusammenarbeit mit {name}?';--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Wie zuverlässig und verbindlich erlebst du dich selbst?' WHERE `text` = 'Wie zuverlässig und verbindlich erlebst du {name}?';--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Wie zufrieden bist du mit deinem Umgang mit den Kindern?' WHERE `text` = 'Wie erlebst du {name} im Umgang mit den Kindern?';--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Wie gelingt dir die Zusammenarbeit mit Familien und im Team?' WHERE `text` = 'Wie gelingt die Zusammenarbeit mit Familien bzw. im Team?';--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Was möchtest du verbessern oder ausprobieren?' WHERE `text` = 'Was könnte {name} noch besser machen oder ausprobieren?';--> statement-breakpoint
UPDATE `review_questions` SET `self_text` = 'Was möchtest du im Gespräch ansprechen?' WHERE `text` = 'Möchtest du sonst noch etwas sagen?';
