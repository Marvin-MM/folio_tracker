import { z } from "zod";

export const TASK_PROFILES = [
  "fast_router",
  "reasoning_planner",
  "research_synthesizer",
  "prompt_guard",
] as const;

export const TaskProfileSchema = z.enum(TASK_PROFILES);
export type TaskProfile = z.infer<typeof TaskProfileSchema>;

export const AI_ADAPTER_TYPES = [
  "openai_compatible",
  "groq",
  "google",
] as const;

export const AiAdapterTypeSchema = z.enum(AI_ADAPTER_TYPES);
export type AiAdapterType = z.infer<typeof AiAdapterTypeSchema>;

export const KNOWN_AI_PROVIDER_SLUGS = [
  "groq",
  "nvidia_nim",
  "openrouter",
  "google_gemini",
  "mistral",
  "cerebras",
] as const;

export const AiProviderSlugSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Slug must be lowercase alphanumeric, '_' or '-'.");

export const CREDENTIAL_SCOPES = [
  "platform_free",
  "platform_paid",
  "user_byok",
] as const;

export const CredentialScopeSchema = z.enum(CREDENTIAL_SCOPES);
export type CredentialScope = z.infer<typeof CredentialScopeSchema>;

export const PROBE_STATUSES = [
  "untested",
  "healthy",
  "no_tools",
  "failed",
] as const;

export const ProbeStatusSchema = z.enum(PROBE_STATUSES);
export type ProbeStatus = z.infer<typeof ProbeStatusSchema>;
