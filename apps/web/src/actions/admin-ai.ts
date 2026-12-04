"use server";

import { db } from "@repo/db";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AiCredentialCreateSchema,
  AiCredentialUpdateSchema,
  AiModelCreateSchema,
  AiModelUpdateSchema,
  AiProviderCreateSchema,
  AiProviderUpdateSchema,
  AiQuotaSettingsUpdateSchema,
  AiRoutingRuleCreateSchema,
  AiRoutingRuleReorderSchema,
  AiRoutingRuleUpdateSchema,
  ProbeModelRequestSchema,
  ResetCircuitBreakerRequestSchema,
  type AiCredentialSummary,
  type ProbeModelResult,
} from "@repo/contracts";
import {
  SecretVaultConfigError,
  SecretVaultTamperError,
} from "@repo/core/security/secret-vault";
import { aiAdminService } from "@repo/core/services/ai-admin-service";
import {
  seedAiCredentialsFromEnv,
  type SeedAiCredentialsFromEnvSummary,
} from "@repo/core/services/ai-env-seeder";
import type { SeedAiDefaultsSummary } from "@repo/db/seed-ai-defaults";
import type {
  AiModelRecord,
  AiProviderRecord,
  AiQuotaSettingsRecord,
  AiRoutingRuleRecord,
} from "@repo/db/schema";
import {
  actionErr,
  actionOk,
  mapErrorToActionResult,
  type ActionResult,
} from "@/actions/types";
import { requireAdmin } from "@/server/dal/auth-guard";
import {
  bustAgentRuntimeCache,
  probeAgentModel,
  resetAgentCircuitBreakers,
} from "@/server/services/agent-runtime-client";

const idInputSchema = z.object({
  id: z.string().trim().min(1, "ID is required."),
});

function mapAdminAiError<T>(error: unknown): ActionResult<T> {
  if (error instanceof SecretVaultConfigError) {
    return actionErr("CONFIGURATION_ERROR", error.message);
  }
  if (error instanceof SecretVaultTamperError) {
    return actionErr("INTERNAL_ERROR", error.message);
  }
  return mapErrorToActionResult<T>(error);
}

export async function adminSeedAiDefaultsAction(): Promise<
  ActionResult<SeedAiDefaultsSummary & { cacheBusted: boolean }>
> {
  try {
    const { user } = await requireAdmin();
    const summary = await aiAdminService.seedDefaults(user.id);
    const bust = await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk({ ...summary, cacheBusted: bust.busted });
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminImportEnvCredentialsAction(): Promise<
  ActionResult<SeedAiCredentialsFromEnvSummary & { cacheBusted: boolean }>
> {
  try {
    await requireAdmin();
    const summary = await seedAiCredentialsFromEnv({
      database: db,
      syncBootstrapSlot: true,
    });
    const bust = await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk({ ...summary, cacheBusted: bust.busted });
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminCreateAiProviderAction(
  input: z.input<typeof AiProviderCreateSchema>
): Promise<ActionResult<AiProviderRecord>> {
  const parsed = AiProviderCreateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid provider details."
    );
  }
  try {
    const { user } = await requireAdmin();
    const created = await aiAdminService.createProvider(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(created);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminUpdateAiProviderAction(
  input: z.input<typeof AiProviderUpdateSchema>
): Promise<ActionResult<AiProviderRecord>> {
  const parsed = AiProviderUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid provider update."
    );
  }
  try {
    const { user } = await requireAdmin();
    const updated = await aiAdminService.updateProvider(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(updated);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminDeleteAiProviderAction(
  input: z.input<typeof idInputSchema>
): Promise<ActionResult<{ id: string; slug: string }>> {
  const parsed = idInputSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Provider ID is required.");
  }
  try {
    const { user } = await requireAdmin();
    const deleted = await aiAdminService.deleteProvider(
      user.id,
      parsed.data.id
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(deleted);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminCreateAiCredentialAction(
  input: z.input<typeof AiCredentialCreateSchema>
): Promise<ActionResult<AiCredentialSummary>> {
  const parsed = AiCredentialCreateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid credential slot details."
    );
  }
  try {
    const { user } = await requireAdmin();
    const created = await aiAdminService.createCredential(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(created);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminUpdateAiCredentialAction(
  input: z.input<typeof AiCredentialUpdateSchema>
): Promise<ActionResult<AiCredentialSummary>> {
  const parsed = AiCredentialUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid credential update."
    );
  }
  try {
    const { user } = await requireAdmin();
    const updated = await aiAdminService.updateCredential(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(updated);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminDeleteAiCredentialAction(
  input: z.input<typeof idInputSchema>
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInputSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Credential ID is required.");
  }
  try {
    const { user } = await requireAdmin();
    const deleted = await aiAdminService.deleteCredential(
      user.id,
      parsed.data.id
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(deleted);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminCreateAiModelAction(
  input: z.input<typeof AiModelCreateSchema>
): Promise<ActionResult<AiModelRecord>> {
  const parsed = AiModelCreateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid AI model details."
    );
  }
  try {
    const { user } = await requireAdmin();
    const created = await aiAdminService.createModel(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(created);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminUpdateAiModelAction(
  input: z.input<typeof AiModelUpdateSchema>
): Promise<ActionResult<AiModelRecord>> {
  const parsed = AiModelUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid AI model update."
    );
  }
  try {
    const { user } = await requireAdmin();
    const updated = await aiAdminService.updateModel(user.id, parsed.data);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(updated);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminDeleteAiModelAction(
  input: z.input<typeof idInputSchema>
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInputSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Model ID is required.");
  }
  try {
    const { user } = await requireAdmin();
    const deleted = await aiAdminService.deleteModel(user.id, parsed.data.id);
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(deleted);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminCreateAiRoutingRuleAction(
  input: z.input<typeof AiRoutingRuleCreateSchema>
): Promise<ActionResult<AiRoutingRuleRecord>> {
  const parsed = AiRoutingRuleCreateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid routing rule."
    );
  }
  try {
    const { user } = await requireAdmin();
    const created = await aiAdminService.createRoutingRule(
      user.id,
      parsed.data
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(created);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminUpdateAiRoutingRuleAction(
  input: z.input<typeof AiRoutingRuleUpdateSchema>
): Promise<ActionResult<AiRoutingRuleRecord>> {
  const parsed = AiRoutingRuleUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid routing rule update."
    );
  }
  try {
    const { user } = await requireAdmin();
    const updated = await aiAdminService.updateRoutingRule(
      user.id,
      parsed.data
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(updated);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminReorderAiRoutingRulesAction(
  input: z.input<typeof AiRoutingRuleReorderSchema>
): Promise<ActionResult<AiRoutingRuleRecord[]>> {
  const parsed = AiRoutingRuleReorderSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid routing reorder payload."
    );
  }
  try {
    const { user } = await requireAdmin();
    const ordered = await aiAdminService.reorderRoutingRules(
      user.id,
      parsed.data
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(ordered);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminDeleteAiRoutingRuleAction(
  input: z.input<typeof idInputSchema>
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInputSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Routing rule ID is required.");
  }
  try {
    const { user } = await requireAdmin();
    const deleted = await aiAdminService.deleteRoutingRule(
      user.id,
      parsed.data.id
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(deleted);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminUpdateAiQuotaSettingsAction(
  input: z.input<typeof AiQuotaSettingsUpdateSchema>
): Promise<ActionResult<AiQuotaSettingsRecord>> {
  const parsed = AiQuotaSettingsUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid AI quota settings."
    );
  }
  try {
    const { user } = await requireAdmin();
    const updated = await aiAdminService.updateQuotaSettings(
      user.id,
      parsed.data
    );
    await bustAgentRuntimeCache();
    revalidatePath("/app/admin/ai");
    return actionOk(updated);
  } catch (error) {
    return mapAdminAiError(error);
  }
}

export async function adminProbeAiModelAction(
  input: z.input<typeof ProbeModelRequestSchema>
): Promise<ActionResult<ProbeModelResult>> {
  const parsed = ProbeModelRequestSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid model probe request."
    );
  }
  try {
    const { user } = await requireAdmin();
    const result = await probeAgentModel(
      { userId: user.id, timezone: user.timezone || "UTC" },
      parsed.data
    );
    revalidatePath("/app/admin/ai");
    return actionOk(result);
  } catch (error) {
    return actionErr(
      "RUNTIME_ERROR",
      error instanceof Error ? error.message : "Failed to probe AI model."
    );
  }
}

export async function adminResetCircuitBreakerAction(
  input: z.input<typeof ResetCircuitBreakerRequestSchema>
): Promise<ActionResult<{ clearedCount: number }>> {
  const parsed = ResetCircuitBreakerRequestSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid circuit-breaker reset request."
    );
  }
  try {
    const { user } = await requireAdmin();
    const result = await resetAgentCircuitBreakers(
      { userId: user.id, timezone: user.timezone || "UTC" },
      parsed.data
    );
    revalidatePath("/app/admin/ai");
    return actionOk(result);
  } catch (error) {
    return actionErr(
      "RUNTIME_ERROR",
      error instanceof Error
        ? error.message
        : "Failed to reset circuit breaker."
    );
  }
}

export async function adminBustAgentCacheAction(): Promise<
  ActionResult<{ busted: boolean; error?: string }>
> {
  try {
    await requireAdmin();
    const result = await bustAgentRuntimeCache();
    if (!result.busted) {
      return actionErr(
        "RUNTIME_ERROR",
        result.error ?? "Agent runtime cache bust failed."
      );
    }
    return actionOk(result);
  } catch (error) {
    return mapAdminAiError(error);
  }
}
