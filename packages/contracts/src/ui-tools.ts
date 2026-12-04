import { z } from "zod";

export const UI_AGENT_TOOL_NAMES = {
  snapshot: "ui_snapshot",
  query: "ui_query",
  act: "ui_act",
} as const;

export const uiSnapshotInputSchema = z.object({
  includeOffPage: z.boolean().optional().default(false),
});

export type UiSnapshotInput = z.infer<typeof uiSnapshotInputSchema>;

export const uiQueryInputSchema = z.object({
  text: z.string().min(1).max(200).optional(),
  within: z.string().min(1).max(200).optional(),
  kind: z.string().min(1).max(80).optional(),
  from: z.number().int().min(0).optional(),
});

export type UiQueryInput = z.infer<typeof uiQueryInputSchema>;

export const uiActArgValueSchema = z.union([
  z.string().max(4_000),
  z.number(),
  z.boolean(),
  z.null(),
]);

export const uiActStepSchema = z.object({
  ref: z.string().min(1).max(240),
  action: z.string().min(1).max(80),
  args: z.array(uiActArgValueSchema).max(12).optional(),
});

export type UiActStep = z.infer<typeof uiActStepSchema>;

export const uiActInputSchema = z.object({
  steps: z.array(uiActStepSchema).min(1).max(12),
});

export type UiActInput = z.infer<typeof uiActInputSchema>;
