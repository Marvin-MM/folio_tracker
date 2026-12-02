import { z } from "zod";
import { ObservedUiChangeSchema, PageContextSchema } from "./context";
import {
  AgentProposalPayloadSchema,
  AgentProposalStatusSchema,
} from "./proposals";

export const AGENT_MESSAGE_ROLES = [
  "user",
  "assistant",
  "system",
  "tool",
] as const;
export type AgentMessageRole = (typeof AGENT_MESSAGE_ROLES)[number];

export const AGENT_MESSAGE_STATUSES = [
  "streaming",
  "completed",
  "aborted",
  "failed",
] as const;
export type AgentMessageStatus = (typeof AGENT_MESSAGE_STATUSES)[number];

export const AGENT_AFFECTED_DOMAINS = [
  "tasks",
  "today",
  "notes",
  "reminders",
  "habits",
  "operations",
  "projects",
  "sidebar",
  "notifications",
] as const;

export const AgentAffectedDomainSchema = z.enum(AGENT_AFFECTED_DOMAINS);
export type AgentAffectedDomain = z.infer<typeof AgentAffectedDomainSchema>;

export const AgentChatRequestSchema = z.object({
  threadId: z.string().min(1).max(64).optional(),
  messages: z.array(z.record(z.string(), z.unknown())).min(1).max(120),
  pageContext: PageContextSchema.optional(),
  recentUiChanges: z.array(ObservedUiChangeSchema).max(20).optional(),
  timezone: z.string().min(1).max(100).optional(),
  clientNowIso: z.string().min(10).max(64).optional(),
});
export type AgentChatRequest = z.infer<typeof AgentChatRequestSchema>;

export const ExecuteProposalRequestSchema = z.object({
  editedPayload: AgentProposalPayloadSchema.optional(),
});
export type ExecuteProposalRequest = z.infer<
  typeof ExecuteProposalRequestSchema
>;

export const ExecuteProposalResponseSchema = z.object({
  proposalId: z.string().min(1),
  actionLogId: z.string().min(1),
  status: z.literal("executed"),
  summary: z.string().min(1),
  affectedDomains: z.array(AgentAffectedDomainSchema),
  createdEntityUrl: z.string().min(1).max(300).optional(),
  undoExpiresAtMs: z.number().int().positive(),
});
export type ExecuteProposalResponse = z.infer<
  typeof ExecuteProposalResponseSchema
>;

export const RejectProposalResponseSchema = z.object({
  proposalId: z.string().min(1),
  status: z.literal("rejected"),
});
export type RejectProposalResponse = z.infer<
  typeof RejectProposalResponseSchema
>;

export const UndoActionResponseSchema = z.object({
  actionLogId: z.string().min(1),
  proposalId: z.string().min(1),
  status: z.literal("undone"),
  summary: z.string().min(1),
  affectedDomains: z.array(AgentAffectedDomainSchema),
});
export type UndoActionResponse = z.infer<typeof UndoActionResponseSchema>;

export const AgentThreadSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  lastRoute: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type AgentThreadSummary = z.infer<typeof AgentThreadSummarySchema>;

export const AgentPersistedProposalStateSchema = z.object({
  id: z.string().min(1),
  proposalType: z.string().min(1),
  summary: z.string().min(1),
  status: AgentProposalStatusSchema,
  expiresAt: z.number().int(),
  executedAt: z.number().int().nullable(),
  actionLogId: z.string().nullable(),
  undoneAt: z.number().int().nullable(),
  createdEntityUrl: z.string().nullable().optional(),
});
export type AgentPersistedProposalState = z.infer<
  typeof AgentPersistedProposalStateSchema
>;

export const AgentThreadDetailSchema = z.object({
  thread: AgentThreadSummarySchema,
  messages: z.array(
    z.object({
      id: z.string().min(1),
      role: z.enum(["user", "assistant", "system", "tool"]),
      parts: z.array(z.record(z.string(), z.unknown())),
      modelUsed: z.string().nullable(),
      providerUsed: z.string().nullable(),
      status: z.enum(["streaming", "completed", "aborted", "failed"]),
      createdAt: z.number().int(),
    })
  ),
  proposals: z.array(AgentPersistedProposalStateSchema),
});
export type AgentThreadDetail = z.infer<typeof AgentThreadDetailSchema>;
