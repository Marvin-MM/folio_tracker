CREATE TABLE `system_nudge_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`local_date_key` text NOT NULL,
	`category` text NOT NULL,
	`template_key` text NOT NULL,
	`deep_link` text NOT NULL,
	`delivery_status` text DEFAULT 'claimed' NOT NULL,
	`sent_at` integer NOT NULL,
	`clicked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "system_nudge_logs_category_check" CHECK("system_nudge_logs"."category" IN ('habit_streak_save', 'habit_momentum', 'task_focus', 'operation_resume', 'circle_social', 'project_collab', 'note_spark', 'feature_discovery', 'cold_start', 'all_done_celebration')),
	CONSTRAINT "system_nudge_logs_delivery_status_check" CHECK("system_nudge_logs"."delivery_status" IN ('claimed', 'delivered', 'failed_expired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `system_nudge_logs_user_local_date_uq` ON `system_nudge_logs` (`user_id`,`local_date_key`);--> statement-breakpoint
CREATE INDEX `system_nudge_logs_user_sent_idx` ON `system_nudge_logs` (`user_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `system_nudge_logs_analytics_idx` ON `system_nudge_logs` (`sent_at`,`category`,`delivery_status`);--> statement-breakpoint
CREATE TABLE `user_nudge_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`preferred_local_hour` integer,
	`tone` text DEFAULT 'balanced' NOT NULL,
	`privacy_mode` integer DEFAULT false NOT NULL,
	`ignored_streak` integer DEFAULT 0 NOT NULL,
	`next_eligible_at` integer,
	`auto_paused_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_nudge_prefs_preferred_hour_check" CHECK("user_nudge_preferences"."preferred_local_hour" IS NULL OR ("user_nudge_preferences"."preferred_local_hour" >= 7 AND "user_nudge_preferences"."preferred_local_hour" <= 21)),
	CONSTRAINT "user_nudge_prefs_tone_check" CHECK("user_nudge_preferences"."tone" IN ('balanced', 'minimal')),
	CONSTRAINT "user_nudge_prefs_ignored_streak_check" CHECK("user_nudge_preferences"."ignored_streak" >= 0)
);
--> statement-breakpoint
CREATE INDEX `user_nudge_prefs_enabled_paused_idx` ON `user_nudge_preferences` (`enabled`,`auto_paused_at`);