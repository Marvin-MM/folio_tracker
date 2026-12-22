import { APICallError, tool, type LanguageModel, type UIMessageChunk } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createDbConnection } from "@repo/db";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import {
  DEFAULT_AI_MODELS,
  seedAiDefaults,
} from "@repo/db/seed-ai-defaults";
import {
  createRateLimitAwareFetch,
  DynamicLlmProviderFactory,
  SmartModelRouter,
} from "../adapters/outbound/llm";
import {
  RedisCircuitBreakerAdapter,
  RedisQuotaAdapter,
} from "../adapters/outbound/redis";
import type { AiRegistryPort } from "../application/ports/outbound/ai-registry-port";
import type { AiRegistrySnapshot } from "../domain/entities/routing";
import { AgentValidationError, QuotaExceededError } from "../domain/errors/agent-errors";

function createTestSnapshot(): AiRegistrySnapshot {
  return {
    providers: [
      {
        id: "prov-groq",
        slug: "groq",
        displayName: "Groq",
        adapterType: "groq",
        baseUrl: "https://api.groq.com/openai/v1",
        isEnabled: true,
      },
      {
        id: "prov-nim",
        slug: "nvidia_nim",
        displayName: "NVIDIA NIM",
        adapterType: "openai_compatible",
        baseUrl: "https://integrate.api.nvidia.com/v1",
        isEnabled: true,
      },
      {
        id: "prov-or",
        slug: "openrouter",
        displayName: "OpenRouter",
        adapterType: "openai_compatible",
        baseUrl: "https://openrouter.ai/api/v1",
        isEnabled: true,
      },
    ],
    credentials: [
      {
        id: "cred-groq-free",
        providerId: "prov-groq",
        label: "Groq Free #1",
        scope: "platform_free",
        ownerUserId: null,
        keyLast4: "1111",
        weight: 100,
        rpmLimit: 30,
        rpdLimit: 1000,
        tpmLimit: 8_000,
        tpdLimit: null,
        isEnabled: true,
      },
      {
        id: "cred-groq-paid",
        providerId: "prov-groq",
        label: "Groq Paid Overflow",
        scope: "platform_paid",
        ownerUserId: null,
        keyLast4: "2222",
        weight: 100,
        rpmLimit: 300,
        rpdLimit: null,
        tpmLimit: 8_000,
        tpdLimit: null,
        isEnabled: true,
      },
      {
        id: "cred-nim-free",
        providerId: "prov-nim",
        label: "NIM Free #1",
        scope: "platform_free",
        ownerUserId: null,
        keyLast4: "3333",
        weight: 100,
        rpmLimit: 40,
        rpdLimit: null,
        tpmLimit: 60_000,
        tpdLimit: null,
        isEnabled: true,
      },
      {
        id: "cred-or-paid",
        providerId: "prov-or",
        label: "OpenRouter Paid",
        scope: "platform_paid",
        ownerUserId: null,
        keyLast4: "4444",
        weight: 100,
        rpmLimit: 100,
        rpdLimit: null,
        tpmLimit: 120_000,
        tpdLimit: null,
        isEnabled: true,
      },
    ],
    models: [
      {
        id: "mod-groq-fast",
        providerId: "prov-groq",
        modelId: "qwen/qwen3.8-27b",
        displayName: "Qwen 3.8 27B",
        contextWindow: 131_072,
        maxOutputTokens: 8_192,
        effectiveTpmCap: 8_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        logsPromptsForTraining: false,
        isEnabled: true,
        lastProbedAt: null,
        lastProbeStatus: "untested",
        lastProbeLatencyMs: null,
      },
      {
        id: "mod-groq-notools",
        providerId: "prov-groq",
        modelId: "no-tools-model",
        displayName: "No Tools Model",
        contextWindow: 32_768,
        maxOutputTokens: 4_096,
        effectiveTpmCap: 30_000,
        supportsTools: false,
        supportsStructuredOutput: false,
        logsPromptsForTraining: false,
        isEnabled: true,
        lastProbedAt: null,
        lastProbeStatus: "untested",
        lastProbeLatencyMs: null,
      },
      {
        id: "mod-nim-70b",
        providerId: "prov-nim",
        modelId: "meta/llama-3.3-70b-instruct",
        displayName: "Llama 3.3 70B",
        contextWindow: 131_072,
        maxOutputTokens: 8_192,
        effectiveTpmCap: 60_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        logsPromptsForTraining: false,
        isEnabled: true,
        lastProbedAt: null,
        lastProbeStatus: "untested",
        lastProbeLatencyMs: null,
      },
      {
        id: "mod-or-logging",
        providerId: "prov-or",
        modelId: "meta-llama/llama-3.3-70b-instruct:free",
        displayName: "OpenRouter Free (Logs Prompts)",
        contextWindow: 131_072,
        maxOutputTokens: 8_192,
        effectiveTpmCap: 40_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        logsPromptsForTraining: true,
        isEnabled: true,
        lastProbedAt: null,
        lastProbeStatus: "untested",
        lastProbeLatencyMs: null,
      },
      {
        id: "mod-or-clean",
        providerId: "prov-or",
        modelId: "openai/gpt-4.1-mini",
        displayName: "GPT-4.1 Mini",
        contextWindow: 128_000,
        maxOutputTokens: 16_384,
        effectiveTpmCap: 120_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        logsPromptsForTraining: false,
        isEnabled: true,
        lastProbedAt: null,
        lastProbeStatus: "untested",
        lastProbeLatencyMs: null,
      },
    ],
    routingRules: [
      {
        id: "rule-notools",
        taskProfile: "reasoning_planner",
        modelRowId: "mod-groq-notools",
        priority: 5,
        maxEstimatedInputTokens: 20_000,
        allowPromptLoggingModels: false,
        isEnabled: true,
      },
      {
        id: "rule-groq",
        taskProfile: "reasoning_planner",
        modelRowId: "mod-groq-fast",
        priority: 10,
        maxEstimatedInputTokens: 2_500,
        allowPromptLoggingModels: false,
        isEnabled: true,
      },
      {
        id: "rule-or-logging",
        taskProfile: "reasoning_planner",
        modelRowId: "mod-or-logging",
        priority: 15,
        maxEstimatedInputTokens: 30_000,
        allowPromptLoggingModels: false,
        isEnabled: true,
      },
      {
        id: "rule-nim",
        taskProfile: "reasoning_planner",
        modelRowId: "mod-nim-70b",
        priority: 20,
        maxEstimatedInputTokens: 50_000,
        allowPromptLoggingModels: false,
        isEnabled: true,
      },
      {
        id: "rule-or-clean",
        taskProfile: "reasoning_planner",
        modelRowId: "mod-or-clean",
        priority: 30,
        maxEstimatedInputTokens: 100_000,
        allowPromptLoggingModels: false,
        isEnabled: true,
      },
    ],
    quotaPolicy: {
      dailyStandardTurns: 40,
      dailyResearchRuns: 5,
      maxStepsPerTurn: 6,
    },
  };
}

function createStubRegistry(snapshot: AiRegistrySnapshot): AiRegistryPort {
  return {
    async getSnapshot() {
      return snapshot;
    },
    async getModelTarget(modelRowId, credentialId) {
      const model = snapshot.models.find((m) => m.id === modelRowId);
      if (!model) return null;
      const provider = snapshot.providers.find((p) => p.id === model.providerId);
      if (!provider) return null;
      const credentials = snapshot.credentials.filter(
        (c) =>
          c.providerId === provider.id &&
          c.isEnabled &&
          (!credentialId || c.id === credentialId)
      );
      return { provider, model, credentials };
    },
    async decryptCredentialKey() {
      return "test-decrypted-key";
    },
    async recordModelProbeResult() {
      // recorded in-memory
    },
    bustCache() {
      // no-op
    },
  };
}

const ZERO_USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: 0,
    cacheWrite: 0,
  },
  outputTokens: {
    total: 5,
    text: 5,
    reasoning: 0,
  },
} as const;

describe("SmartModelRouter — Token-Aware Routing, Proactive Cooldown, Failover, Quotas & Probe", () => {
  it("routes short turns to Groq free first, bypasses Groq 8K TPM cap on 9,000-token turns, and filters tools & prompt-logging models", async () => {
    const snapshot = createTestSnapshot();
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
    const router = new SmartModelRouter({
      aiRegistry: createStubRegistry(snapshot),
      circuitBreaker,
      providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
      randomFn: () => 0,
    });

    // Short turn (< 2,500 tokens) with requireTools=true:
    // - skips no-tools-model (supportsTools=false)
    // - skips OpenRouter free logging model (logsPromptsForTraining=true)
    // - hits Groq platform_free BEFORE Groq platform_paid overflow!
    const shortCandidates = await router.selectCandidates({
      taskProfile: "reasoning_planner",
      estimatedInputTokens: 1_200,
      requireTools: true,
      allowPromptLogging: false,
    });

    expect(shortCandidates[0]?.provider.slug).toBe("groq");
    expect(shortCandidates[0]?.credential.scope).toBe("platform_free");
    expect(shortCandidates[1]?.provider.slug).toBe("nvidia_nim");
    expect(shortCandidates[1]?.credential.scope).toBe("platform_free");
    // Paid overflow comes strictly after healthy platform_free slots
    expect(shortCandidates[2]?.credential.scope).toBe("platform_paid");
    expect(shortCandidates.some((c) => c.model.id === "mod-groq-notools")).toBe(
      false
    );
    expect(shortCandidates.some((c) => c.model.id === "mod-or-logging")).toBe(
      false
    );

    // Heavy 9,000-token turn: automatically bypasses Groq (8,000 TPM cap & 2,500 maxEstimatedInputTokens)
    const heavyCandidates = await router.selectCandidates({
      taskProfile: "reasoning_planner",
      estimatedInputTokens: 9_000,
      requireTools: true,
      allowPromptLogging: false,
    });

    expect(heavyCandidates.some((c) => c.provider.slug === "groq")).toBe(false);
    expect(heavyCandidates[0]?.provider.slug).toBe("nvidia_nim");
    expect(heavyCandidates[1]?.provider.slug).toBe("openrouter");
    expect(heavyCandidates[1]?.model.modelId).toBe("openai/gpt-4.1-mini");

    // When allowPromptLogging=true, the logging model becomes eligible
    const loggingAllowed = await router.selectCandidates({
      taskProfile: "reasoning_planner",
      estimatedInputTokens: 9_000,
      requireTools: true,
      allowPromptLogging: true,
    });
    expect(loggingAllowed.some((c) => c.model.id === "mod-or-logging")).toBe(
      true
    );
  });

  it("proactively cools down a credential via rate-limit headers before hitting 429", async () => {
    const snapshot = createTestSnapshot();
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
    const router = new SmartModelRouter({
      aiRegistry: createStubRegistry(snapshot),
      circuitBreaker,
      providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
    });

    const wrappedFetch = createRateLimitAwareFetch({
      baseFetch: (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "x-ratelimit-remaining-tokens": "500",
            "x-ratelimit-reset-tokens": "15s",
          },
        })) as unknown as typeof fetch,
      circuitBreaker,
      providerSlug: "groq",
      credentialId: "cred-groq-free",
      modelId: "qwen/qwen3.8-27b",
    });

    await wrappedFetch("https://api.groq.com/openai/v1/chat/completions");

    const nextCandidates = await router.selectCandidates({
      taskProfile: "reasoning_planner",
      estimatedInputTokens: 1_000,
      requireTools: true,
      allowPromptLogging: false,
    });

    // Groq free slot is now skipped cleanly; NVIDIA NIM free slot takes over!
    expect(
      nextCandidates.some((c) => c.credential.id === "cred-groq-free")
    ).toBe(false);
    expect(nextCandidates[0]?.provider.slug).toBe("nvidia_nim");

    const cbSnapshot = await circuitBreaker.getSnapshot();
    expect(cbSnapshot.cooldowns).toHaveLength(1);
    expect(cbSnapshot.cooldowns[0]?.reason).toContain("remaining_tokens=500");
    expect(cbSnapshot.telemetry[0]?.proactiveCooldowns).toBe(1);
  });

  it("executes pre-first-token 429 failover across providers inside the same SSE stream with data-status notice", async () => {
    const snapshot = createTestSnapshot();
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });

    const groqRateLimitedModel = new MockLanguageModelV3({
      provider: "groq",
      modelId: "qwen/qwen3.8-27b",
      doStream: async () => {
        throw new APICallError({
          message: "Rate limit exceeded",
          url: "https://api.groq.com/openai/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { "retry-after": "45" },
          isRetryable: true,
        });
      },
    });

    const nimHealthyModel = new MockLanguageModelV3({
      provider: "nvidia_nim",
      modelId: "meta/llama-3.3-70b-instruct",
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t-1" },
            { type: "text-delta", id: "t-1", delta: "Fallback " },
            { type: "text-delta", id: "t-1", delta: "succeeded." },
            { type: "text-end", id: "t-1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: ZERO_USAGE,
            },
          ],
        }),
      }),
    });

    const router = new SmartModelRouter({
      aiRegistry: createStubRegistry(snapshot),
      circuitBreaker,
      providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
      resolveModel: async (candidate): Promise<LanguageModel> => {
        if (candidate.provider.slug === "groq") {
          return groqRateLimitedModel as unknown as LanguageModel;
        }
        return nimHealthyModel as unknown as LanguageModel;
      },
    });

    const handle = await router.streamWithFailover({
      taskProfile: "reasoning_planner",
      estimatedInputTokens: 1_000,
      requireTools: true,
      allowPromptLogging: false,
      instructions: "Be helpful.",
      messages: [{ role: "user", content: "Plan my week." }],
    });

    const chunks: Array<{ type: string; delta?: string; data?: unknown }> = [];
    const reader = handle.uiChunkStream.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value as { type: string; delta?: string; data?: unknown });
    }

    // Emitted data-status fallback notification before Candidate 2's text chunks
    const statusChunk = chunks.find((c) => c.type === "data-status");
    expect(statusChunk).toMatchObject({ transient: true });
    expect(statusChunk?.data).toMatchObject({
      message: "Still working on it…",
      fromProvider: "groq",
      toProvider: "nvidia_nim",
    });

    const text = chunks
      .filter((c) => c.type === "text-delta")
      .map((c) => c.delta ?? "")
      .join("");
    expect(text).toBe("Fallback succeeded.");

    // Groq credential was put in circuit-breaker cooldown >= 90s on 429
    const cb = await circuitBreaker.getSnapshot();
    const groqCooldown = cb.cooldowns.find(
      (c) => c.credentialId === "cred-groq-free"
    );
    expect(groqCooldown).toBeDefined();
    expect(groqCooldown?.cooldownRemainingSec).toBeGreaterThanOrEqual(85);
  });

  it("moves on from a silent model, but never once the answer has started", async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const slowModel = (chunksBeforePause: string[]) => new MockLanguageModelV3({
      provider: "groq",
      modelId: "qwen/qwen3.8-27b",
      doStream: async () => ({
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "text-start", id: "s" });
            for (const delta of chunksBeforePause) controller.enqueue({ type: "text-delta", id: "s", delta });
            await pause(150);
            controller.enqueue({ type: "text-delta", id: "s", delta: "late" });
            controller.enqueue({ type: "text-end", id: "s" });
            controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE });
            controller.close();
          },
        }),
      }),
    });
    const quickModel = () => new MockLanguageModelV3({
      provider: "nvidia_nim",
      modelId: "meta/llama-3.3-70b-instruct",
      doStream: async () => ({
        stream: simulateReadableStream({ chunks: [
          { type: "text-start", id: "q" },
          { type: "text-delta", id: "q", delta: "Quick answer." },
          { type: "text-end", id: "q" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE },
        ] }),
      }),
    });
    const answer = async (first: MockLanguageModelV3) => {
      const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
      const fallback = quickModel();
      const router = new SmartModelRouter({
        aiRegistry: createStubRegistry(createTestSnapshot()),
        circuitBreaker,
        providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
        silentModelMs: 50,
        resolveModel: async (candidate): Promise<LanguageModel> => (candidate.provider.slug === "groq" ? first : fallback) as unknown as LanguageModel,
      });
      const handle = await router.streamWithFailover({
        taskProfile: "reasoning_planner", estimatedInputTokens: 1_000, requireTools: true, allowPromptLogging: false,
        instructions: "Be helpful.", messages: [{ role: "user", content: "Plan my week." }],
      });
      let text = "";
      const reader = handle.uiChunkStream.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return { text, fallbackCalls: fallback.doStreamCalls.length };
        const chunk = value as { type: string; delta?: string };
        if (chunk.type === "text-delta") text += chunk.delta;
      }
    };
    expect(await answer(slowModel([]))).toEqual({ text: "Quick answer.", fallbackCalls: 1 });
    expect(await answer(slowModel(["Started, "]))).toEqual({ text: "Started, late", fallbackCalls: 0 });
  });

  it("can recover after a read-only lookup without leaking the failed attempt or replaying a write", async () => {
    const rejectsSecondStep = (toolName: string) => new MockLanguageModelV3({
      provider: "groq",
      modelId: "qwen/qwen3.8-27b",
      doStream: [
        { stream: simulateReadableStream({ chunks: [
          { type: "tool-call", toolCallId: "first-call", toolName, input: "{}" },
          { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: ZERO_USAGE },
        ] }) },
        { stream: simulateReadableStream({ chunks: [{ type: "error", error: new Error("Provider failed after tool step") }] }) },
      ],
    });
    for (const readOnly of [true, false]) {
      const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
      const toolName = readOnly ? "findWritableNotes" : "proposeNoteUpdate";
      let calls = 0;
      let fallbackCalls = 0;
      const primary = rejectsSecondStep(toolName);
      const fallback = new MockLanguageModelV3({
        provider: "nvidia_nim", modelId: "meta/llama-3.3-70b-instruct",
        doStream: async () => {
          fallbackCalls++;
          return { stream: simulateReadableStream({ chunks: [
            { type: "text-start", id: "fallback" },
            { type: "text-delta", id: "fallback", delta: "Ready after fallback." },
            { type: "text-end", id: "fallback" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE },
          ] }) };
        },
      });
      const router = new SmartModelRouter({
        aiRegistry: createStubRegistry(createTestSnapshot()),
        circuitBreaker,
        providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
        resolveModel: async (candidate) => candidate.provider.slug === "groq" ? primary : fallback,
      });
      const finishes: boolean[] = [];
      const { uiChunkStream } = await router.streamWithFailover({
        taskProfile: "reasoning_planner", estimatedInputTokens: 1000, requireTools: true,
        allowPromptLogging: false, instructions: "Be helpful.", maxSteps: 3,
        messages: [{ role: "user", content: "Update my note." }],
        tools: { [toolName]: tool({
          inputSchema: z.object({}),
          execute: async () => {
            calls++;
            return { result: "Tool finished" };
          },
        }) },
        onFinish: async ({ failed }) => { finishes.push(Boolean(failed)); },
      });
      const chunks: UIMessageChunk[] = [];
      for await (const chunk of uiChunkStream) chunks.push(chunk as UIMessageChunk);
      expect(calls).toBe(1);
      expect(fallbackCalls).toBe(Number(readOnly));
      expect(chunks.some(({ type }) => type === "tool-output-available")).toBe(!readOnly);
      expect(chunks.some(({ type }) => type === "error")).toBe(!readOnly);
      expect(finishes).toEqual([!readOnly]);
    }
  });

  it("keeps a recovered tool validation error out of provider failure state", async () => {
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
    const model = new MockLanguageModelV3({
      provider: "groq", modelId: "qwen/qwen3.8-27b",
      doStream: [
        { stream: simulateReadableStream({ chunks: [
          { type: "tool-call", toolCallId: "validation", toolName: "resolveLocalTimes", input: "{}" },
          { type: "tool-call", toolCallId: "bad-input", toolName: "resolveLocalTimes", input: '{"time":false}' },
          { type: "tool-call", toolCallId: "second-validation", toolName: "resolveLocalTimes", input: '{"time":"9:30"}' },
          { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: ZERO_USAGE },
        ] }) },
        { stream: simulateReadableStream({ chunks: [
          { type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: "Please choose another time." },
          { type: "text-end", id: "text" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: ZERO_USAGE },
        ] }) },
      ],
    });
    const router = new SmartModelRouter({
      aiRegistry: createStubRegistry(createTestSnapshot()), circuitBreaker,
      providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }), resolveModel: async () => model,
    });
    const finishes: unknown[] = [];
    const { uiChunkStream } = await router.streamWithFailover({
      taskProfile: "reasoning_planner", estimatedInputTokens: 1_000, requireTools: true,
      allowPromptLogging: false, instructions: "Help with task reminders.", maxSteps: 3,
      messages: [{ role: "user", content: "Schedule my reminder." }],
      tools: { resolveLocalTimes: tool({
        inputSchema: z.object({ time: z.string().optional() }),
        execute: async (): Promise<{ success: boolean }> => { throw new AgentValidationError("Choose another local time."); },
      }) },
      onFinish: async (summary) => { finishes.push(summary); },
    });
    const chunks: UIMessageChunk[] = [];
    for await (const chunk of uiChunkStream) chunks.push(chunk as UIMessageChunk);
    expect(chunks.map(({ type }) => type)).toContain("tool-input-error");
    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({
      failed: false, parts: [
        { type: "tool-resolveLocalTimes", state: "output-error", toolCallId: "validation" },
        { type: "tool-resolveLocalTimes", state: "output-error", toolCallId: "bad-input" },
        { type: "tool-resolveLocalTimes", state: "output-error", toolCallId: "second-validation" },
        { type: "text", text: "Please choose another time." },
      ],
    });
    expect((await circuitBreaker.getSnapshot()).cooldowns).toEqual([]);
  });

  it("enforces per-user sliding daily quotas via RedisQuotaAdapter", async () => {
    const quota = new RedisQuotaAdapter({ kind: "memory" });

    const r1 = await quota.consumeOrThrow({
      userId: "user-1",
      bucket: "research_run",
      limit: 2,
    });
    expect(r1.used).toBe(1);
    expect(r1.remaining).toBe(1);

    const r2 = await quota.consumeOrThrow({
      userId: "user-1",
      bucket: "research_run",
      limit: 2,
    });
    expect(r2.used).toBe(2);
    expect(r2.remaining).toBe(0);

    await expect(
      quota.consumeOrThrow({
        userId: "user-1",
        bucket: "research_run",
        limit: 2,
      })
    ).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("distinguishes a healthy probe from a provider error during its tool check", async () => {
    const snapshot = createTestSnapshot();
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });

    const probeTokenBudgets: Array<number | undefined> = [];
    let rejectToolCheck = false;
    const healthyToolModel = new MockLanguageModelV3({
      provider: "groq",
      modelId: "qwen/qwen3.8-27b",
      doGenerate: async ({ maxOutputTokens }) => {
        probeTokenBudgets.push(maxOutputTokens);
        if (probeTokenBudgets.length % 2 === 1) {
          return {
            content: [
              {
                type: "text",
                text: '{"ok":true,"echo":"folio-probe"}',
              },
            ],
            finishReason: { unified: "stop", raw: "stop" },
            usage: ZERO_USAGE,
            warnings: [],
          };
        }
        if (rejectToolCheck) {
          throw new APICallError({
            message: "Rate limited", statusCode: 429, url: "https://api.groq.com/", requestBodyValues: {},
          });
        }
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "tc-1",
              toolName: "ui_act",
              input: JSON.stringify({
                steps: [
                  { ref: "Priority", action: "setValue", args: ["high"] },
                ],
              }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: ZERO_USAGE,
          warnings: [],
        };
      },
    });

    const router = new SmartModelRouter({
      aiRegistry: createStubRegistry(snapshot),
      circuitBreaker,
      providerFactory: new DynamicLlmProviderFactory({ circuitBreaker }),
      resolveModel: async () =>
        healthyToolModel as unknown as LanguageModel,
    });

    const probe = await router.probeModel({ modelRowId: "mod-groq-fast" });
    expect(probe.status).toBe("healthy");
    expect(probe.httpOk).toBe(true);
    expect(probe.structuredJsonOk).toBe(true);
    expect(probe.toolCallingOk).toBe(true);
    expect(probe.clientToolSchemaOk).toBe(true);
    expect(probeTokenBudgets).toEqual([1_024, 1_024]);

    rejectToolCheck = true;
    const rateLimited = await router.probeModel({ modelRowId: "mod-groq-fast" });
    expect(rateLimited).toMatchObject({
      status: "failed", httpOk: true, structuredJsonOk: true, toolCallingOk: false,
      errorSummary: expect.stringContaining("HTTP 429"),
    });
  });

  it("idempotently seeds default providers, models, routing templates, and quotas", async () => {
    const conn = createDbConnection({ url: ":memory:" });
    await conn.pragmasReady;
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });

    const first = await seedAiDefaults(conn.db);
    expect(first.providersCreated).toBe(4);
    expect(first.modelsCreated).toBe(DEFAULT_AI_MODELS.length);
    expect(first.routingRulesCreated).toBeGreaterThanOrEqual(10);
    expect(first.quotaSettingsCreated).toBe(true);

    const second = await seedAiDefaults(conn.db);
    expect(second.providersCreated).toBe(0);
    expect(second.modelsCreated).toBe(0);
    expect(second.routingRulesCreated).toBe(0);
    expect(second.quotaSettingsCreated).toBe(false);

    conn.client.close();
  });
});
