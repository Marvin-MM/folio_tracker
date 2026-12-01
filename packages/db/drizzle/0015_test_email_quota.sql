CREATE TABLE `test_email_reservations` (
	`user_id` text NOT NULL,
	`request_id` text NOT NULL,
	`reserved_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `request_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
