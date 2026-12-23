CREATE TABLE `review_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`text` text NOT NULL,
	`kind` text DEFAULT 'text' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `review_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`review_id` integer NOT NULL,
	`respondent_id` integer NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`submitted_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`respondent_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_requests_review_respondent_idx` ON `review_requests` (`review_id`,`respondent_id`);--> statement-breakpoint
CREATE INDEX `review_requests_respondent_idx` ON `review_requests` (`respondent_id`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`employee_id` integer NOT NULL,
	`title` text NOT NULL,
	`with_360` integer DEFAULT true NOT NULL,
	`questions` text DEFAULT '[]' NOT NULL,
	`due_date` text,
	`questionnaire_closed_at` text,
	`meeting_date` text,
	`meeting_time` text,
	`location` text,
	`feedback` text,
	`feedback_shared_at` text,
	`closed_at` text,
	`answers_deleted_at` text,
	`created_by` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text,
	FOREIGN KEY (`employee_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `reviews_employee_idx` ON `reviews` (`employee_id`);--> statement-breakpoint
INSERT INTO `review_questions` (`text`, `kind`, `sort_order`) VALUES
  ('Was schätzt du an der Zusammenarbeit mit {name}?', 'text', 1),
  ('Wie zuverlässig und verbindlich erlebst du {name}?', 'skala', 2),
  ('Wie erlebst du {name} im Umgang mit den Kindern?', 'skala', 3),
  ('Wie gelingt die Zusammenarbeit mit Familien bzw. im Team?', 'skala', 4),
  ('Was könnte {name} noch besser machen oder ausprobieren?', 'text', 5),
  ('Möchtest du sonst noch etwas sagen?', 'text', 6);
