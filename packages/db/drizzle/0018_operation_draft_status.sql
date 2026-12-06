ALTER TABLE `operations` ADD `status` text DEFAULT 'published' NOT NULL;--> statement-breakpoint
CREATE INDEX `operations_owner_status_idx` ON `operations` (`owner_id`,`status`);
