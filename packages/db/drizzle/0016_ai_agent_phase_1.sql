CREATE TABLE `agent_action_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`proposal_id` text NOT NULL,
	`user_id` text NOT NULL,
	`action_type` text NOT NULL,
	`before_snapshot_json` text,
	`after_snapshot_json` text,
	`undone_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`proposal_id`) REFERENCES `agent_proposals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_action_logs_proposal_idx` ON `agent_action_logs` (`proposal_id`);--> statement-breakpoint
CREATE INDEX `agent_action_logs_user_created_idx` ON `agent_action_logs` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`parts_json` text NOT NULL,
	`model_used` text,
	`provider_used` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`status` text DEFAULT 'completed' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `agent_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_messages_role_check" CHECK("agent_messages"."role" IN ('user', 'assistant', 'system', 'tool')),
	CONSTRAINT "agent_messages_status_check" CHECK("agent_messages"."status" IN ('streaming', 'completed', 'aborted', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `agent_messages_thread_created_idx` ON `agent_messages` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_messages_user_created_idx` ON `agent_messages` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`user_id` text NOT NULL,
	`proposal_type` text NOT NULL,
	`summary` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`executed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `agent_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "agent_proposals_status_check" CHECK("agent_proposals"."status" IN ('pending', 'executed', 'rejected', 'expired', 'undone'))
);
--> statement-breakpoint
CREATE INDEX `agent_proposals_user_status_expires_idx` ON `agent_proposals` (`user_id`,`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `agent_proposals_thread_created_idx` ON `agent_proposals` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`rolling_summary` text,
	`compacted_up_to_message_id` text,
	`last_route` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_threads_user_updated_idx` ON `agent_threads` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `ai_models` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`display_name` text NOT NULL,
	`context_window` integer NOT NULL,
	`max_output_tokens` integer NOT NULL,
	`effective_tpm_cap` integer,
	`supports_tools` integer DEFAULT true NOT NULL,
	`supports_structured_output` integer DEFAULT false NOT NULL,
	`logs_prompts_for_training` integer DEFAULT false NOT NULL,
	`is_enabled` integer DEFAULT true NOT NULL,
	`last_probed_at` integer,
	`last_probe_status` text DEFAULT 'untested' NOT NULL,
	`last_probe_latency_ms` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`provider_id`) REFERENCES `ai_providers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_models_probe_status_check" CHECK("ai_models"."last_probe_status" IN ('untested', 'healthy', 'no_tools', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_models_provider_model_uidx` ON `ai_models` (`provider_id`,`model_id`);--> statement-breakpoint
CREATE INDEX `ai_models_enabled_idx` ON `ai_models` (`is_enabled`);--> statement-breakpoint
CREATE TABLE `ai_provider_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`label` text NOT NULL,
	`scope` text NOT NULL,
	`owner_user_id` text,
	`encrypted_api_key` text NOT NULL,
	`key_iv` text NOT NULL,
	`key_auth_tag` text NOT NULL,
	`key_last4` text NOT NULL,
	`weight` integer DEFAULT 100 NOT NULL,
	`rpm_limit` integer,
	`rpd_limit` integer,
	`tpm_limit` integer,
	`tpd_limit` integer,
	`is_enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`provider_id`) REFERENCES `ai_providers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_provider_credentials_scope_check" CHECK("ai_provider_credentials"."scope" IN ('platform_free', 'platform_paid', 'user_byok')),
	CONSTRAINT "ai_provider_credentials_byok_owner_check" CHECK(("ai_provider_credentials"."scope" = 'user_byok' AND "ai_provider_credentials"."owner_user_id" IS NOT NULL) OR ("ai_provider_credentials"."scope" != 'user_byok' AND "ai_provider_credentials"."owner_user_id" IS NULL)),
	CONSTRAINT "ai_provider_credentials_weight_positive_check" CHECK("ai_provider_credentials"."weight" > 0)
);
--> statement-breakpoint
CREATE INDEX `ai_provider_credentials_provider_enabled_scope_idx` ON `ai_provider_credentials` (`provider_id`,`is_enabled`,`scope`);--> statement-breakpoint
CREATE INDEX `ai_provider_credentials_owner_user_idx` ON `ai_provider_credentials` (`owner_user_id`);--> statement-breakpoint
CREATE TABLE `ai_providers` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`display_name` text NOT NULL,
	`adapter_type` text NOT NULL,
	`base_url` text NOT NULL,
	`is_enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "ai_providers_adapter_type_check" CHECK("ai_providers"."adapter_type" IN ('openai_compatible', 'groq', 'google'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_providers_slug_unique` ON `ai_providers` (`slug`);--> statement-breakpoint
CREATE INDEX `ai_providers_enabled_idx` ON `ai_providers` (`is_enabled`);--> statement-breakpoint
CREATE TABLE `ai_quota_settings` (
	`id` text PRIMARY KEY DEFAULT 'default' NOT NULL,
	`daily_standard_turns` integer DEFAULT 40 NOT NULL,
	`daily_research_runs` integer DEFAULT 5 NOT NULL,
	`max_steps_per_turn` integer DEFAULT 6 NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "ai_quota_settings_standard_turns_check" CHECK("ai_quota_settings"."daily_standard_turns" > 0),
	CONSTRAINT "ai_quota_settings_research_runs_check" CHECK("ai_quota_settings"."daily_research_runs" >= 0),
	CONSTRAINT "ai_quota_settings_max_steps_check" CHECK("ai_quota_settings"."max_steps_per_turn" > 0)
);
--> statement-breakpoint
CREATE TABLE `ai_routing_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`task_profile` text NOT NULL,
	`model_row_id` text NOT NULL,
	`priority` integer DEFAULT 100 NOT NULL,
	`max_estimated_input_tokens` integer,
	`allow_prompt_logging_models` integer DEFAULT false NOT NULL,
	`is_enabled` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`model_row_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_routing_rules_task_profile_check" CHECK("ai_routing_rules"."task_profile" IN ('fast_router', 'reasoning_planner', 'research_synthesizer', 'prompt_guard'))
);
--> statement-breakpoint
CREATE INDEX `ai_routing_rules_profile_enabled_priority_idx` ON `ai_routing_rules` (`task_profile`,`is_enabled`,`priority`);--> statement-breakpoint
CREATE INDEX `ai_routing_rules_model_row_idx` ON `ai_routing_rules` (`model_row_id`);--> statement-breakpoint
CREATE TABLE `workspace_embeddings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`embedding_model` text DEFAULT 'bge-small-en-v1.5' NOT NULL,
	`embedding` F32_BLOB(384) NOT NULL,
	`snippet` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "workspace_embeddings_entity_type_check" CHECK("workspace_embeddings"."entity_type" IN ('note', 'operation', 'task')),
	CONSTRAINT "workspace_embeddings_snippet_length_check" CHECK(length("workspace_embeddings"."snippet") <= 400)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_embeddings_entity_uidx` ON `workspace_embeddings` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `workspace_embeddings_user_entity_type_idx` ON `workspace_embeddings` (`user_id`,`entity_type`);--> statement-breakpoint
CREATE INDEX `workspace_embeddings_user_model_idx` ON `workspace_embeddings` (`user_id`,`embedding_model`);