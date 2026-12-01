CREATE TABLE `notification_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`envelope` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_outbox_created_idx` ON `notification_outbox` (`created_at`,`id`);--> statement-breakpoint
ALTER TABLE `notifications` ADD `deep_link` text;--> statement-breakpoint
ALTER TABLE `notifications` ADD `delivery_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_user_delivery_key_uq` ON `notifications` (`user_id`,`delivery_key`);