import type {
  AiCredentialEntity,
  AiRegistrySnapshot,
  CandidateSelectionInput,
  RoutedCandidate,
} from "../entities/routing";

export const OUTPUT_HEADROOM_TOKENS = 1_500;
export const DEFAULT_MAX_FAILOVER_ATTEMPTS = 3;

export function makeCooldownKey(credentialId: string, modelId: string): string {
  return `${credentialId}::${modelId}`;
}

/**
 * Deterministic-compatible weighted permutation for credential slots in the same tier.
 * Higher `weight` slots are probabilistically favored first while still preserving
 * every healthy slot as a fallback in the returned array.
 */
export function orderCredentialsByWeight(
  credentials: readonly AiCredentialEntity[],
  randomFn: () => number = Math.random
): AiCredentialEntity[] {
  if (credentials.length <= 1) {
    return [...credentials];
  }

  const remaining = [...credentials];
  const ordered: AiCredentialEntity[] = [];

  while (remaining.length > 0) {
    const totalWeight = remaining.reduce(
      (sum, item) => sum + Math.max(1, item.weight),
      0
    );
    const draw = Math.min(Math.max(randomFn(), 0), 0.999999999) * totalWeight;
    let cumulative = 0;
    let chosenIdx = 0;

    for (let i = 0; i < remaining.length; i += 1) {
      cumulative += Math.max(1, remaining[i]!.weight);
      if (draw < cumulative) {
        chosenIdx = i;
        break;
      }
    }

    const [picked] = remaining.splice(chosenIdx, 1);
    if (picked) {
      ordered.push(picked);
    }
  }

  return ordered;
}

/**
 * Selects compliant, token-safe, healthy candidates for a given Task Profile.
 *
 * Invariants:
 * 1. Skips rules/models/credentials whose token cap cannot accommodate `estimatedInputTokens + 1500`.
 * 2. Filters out models without tool support when `requireTools === true`.
 * 3. Filters out prompt-logging models unless allowed by caller or rule.
 * 4. Skips any `(credentialId, modelId)` currently in Redis circuit-breaker cooldown.
 * 5. Prefers healthy `platform_free` credentials (weighted) strictly before `platform_paid` overflow.
 */
export function selectRoutedCandidates(
  snapshot: AiRegistrySnapshot,
  activeCooldownKeys: ReadonlySet<string>,
  input: CandidateSelectionInput,
  randomFn: () => number = Math.random
): RoutedCandidate[] {
  const requiredTokens = Math.max(0, input.estimatedInputTokens) + OUTPUT_HEADROOM_TOKENS;

  const providersById = new Map(
    snapshot.providers.filter((p) => p.isEnabled).map((p) => [p.id, p])
  );
  const modelsById = new Map(
    snapshot.models.filter((m) => m.isEnabled).map((m) => [m.id, m])
  );

  const credentialsByProvider = new Map<string, AiCredentialEntity[]>();
  for (const cred of snapshot.credentials) {
    if (!cred.isEnabled) continue;
    if (cred.scope === "user_byok") {
      if (!input.userId || cred.ownerUserId !== input.userId) continue;
    }
    const list = credentialsByProvider.get(cred.providerId) ?? [];
    list.push(cred);
    credentialsByProvider.set(cred.providerId, list);
  }

  const matchingRules = snapshot.routingRules
    .filter((rule) => rule.isEnabled && rule.taskProfile === input.taskProfile)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const freeTierCandidates: RoutedCandidate[] = [];
  const paidOverflowCandidates: RoutedCandidate[] = [];

  for (const rule of matchingRules) {
    if (
      rule.maxEstimatedInputTokens !== null &&
      input.estimatedInputTokens > rule.maxEstimatedInputTokens
    ) {
      continue;
    }

    const model = modelsById.get(rule.modelRowId);
    if (!model) continue;

    if (input.requireTools && !model.supportsTools) {
      continue;
    }

    if (
      model.logsPromptsForTraining &&
      !input.allowPromptLogging &&
      !rule.allowPromptLoggingModels
    ) {
      continue;
    }

    // Prompt Guard 22M has a 512-token context window; only enforce OUTPUT_HEADROOM_TOKENS
    // on generative profiles (prompt_guard returns a single token classification).
    const headroom =
      input.taskProfile === "prompt_guard" ? 32 : OUTPUT_HEADROOM_TOKENS;
    const totalProjected = Math.max(0, input.estimatedInputTokens) + headroom;

    if (totalProjected > model.contextWindow) {
      continue;
    }

    if (
      model.effectiveTpmCap !== null &&
      requiredTokens > model.effectiveTpmCap &&
      input.taskProfile !== "prompt_guard"
    ) {
      continue;
    }

    const provider = providersById.get(model.providerId);
    if (!provider) continue;

    const providerCreds = credentialsByProvider.get(provider.id) ?? [];
    if (providerCreds.length === 0) continue;

    const eligibleCreds = providerCreds.filter((cred) => {
      if (
        cred.tpmLimit !== null &&
        requiredTokens > cred.tpmLimit &&
        input.taskProfile !== "prompt_guard"
      ) {
        return false;
      }
      return !activeCooldownKeys.has(makeCooldownKey(cred.id, model.modelId));
    });

    if (eligibleCreds.length === 0) continue;

    const freeCreds = orderCredentialsByWeight(
      eligibleCreds.filter((c) => c.scope === "platform_free"),
      randomFn
    );
    const paidCreds = orderCredentialsByWeight(
      eligibleCreds.filter((c) => c.scope === "platform_paid"),
      randomFn
    );

    for (const cred of freeCreds) {
      freeTierCandidates.push({
        ruleId: rule.id,
        taskProfile: rule.taskProfile,
        priority: rule.priority,
        provider,
        model,
        credential: cred,
      });
    }

    for (const cred of paidCreds) {
      paidOverflowCandidates.push({
        ruleId: rule.id,
        taskProfile: rule.taskProfile,
        priority: rule.priority,
        provider,
        model,
        credential: cred,
      });
    }
  }

  const expectedTpm = input.expectedInputTokensPerMinute ?? 0;
  const fitsTurn = (candidate: RoutedCandidate) =>
    Math.min(candidate.model.effectiveTpmCap ?? Infinity, candidate.credential.tpmLimit ?? Infinity)
      >= expectedTpm;
  return [freeTierCandidates, paidOverflowCandidates].flatMap((tier) => [
    ...tier.filter(fitsTurn),
    ...tier.filter((candidate) => !fitsTurn(candidate)),
  ]);
}

/**
 * Selects up to `maxAttempts` failover candidates prioritizing distinct providers first
 * so a provider-wide outage or 429 burst cleanly fails over across distinct vendors.
 */
export function planCrossProviderFailover(
  candidates: readonly RoutedCandidate[],
  maxAttempts: number = DEFAULT_MAX_FAILOVER_ATTEMPTS
): RoutedCandidate[] {
  if (candidates.length === 0 || maxAttempts <= 0) {
    return [];
  }

  const chosen: RoutedCandidate[] = [];
  const seenProviders = new Set<string>();
  const deferred: RoutedCandidate[] = [];

  for (const candidate of candidates) {
    if (!seenProviders.has(candidate.provider.slug)) {
      seenProviders.add(candidate.provider.slug);
      chosen.push(candidate);
      if (chosen.length >= maxAttempts) {
        return chosen;
      }
    } else {
      deferred.push(candidate);
    }
  }

  for (const extra of deferred) {
    if (chosen.length >= maxAttempts) break;
    chosen.push(extra);
  }

  return chosen;
}
