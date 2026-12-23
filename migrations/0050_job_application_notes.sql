-- Deleting a job application also deletes its subject, and with it the internal notes about the applicant.
CREATE TRIGGER `job_applications_cleanup` AFTER DELETE ON `job_applications` BEGIN
  DELETE FROM `subjects` WHERE `id` = OLD.`subject_id`;
END;
--> statement-breakpoint
-- Notes left behind by applications that are already gone
DELETE FROM `subjects` WHERE `type` = 'job_application' AND `id` NOT IN (SELECT `subject_id` FROM `job_applications` WHERE `subject_id` IS NOT NULL);
