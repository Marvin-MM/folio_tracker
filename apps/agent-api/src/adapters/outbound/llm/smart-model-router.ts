import {
  APICallError,
  createUIMessageStream,
  generateText,
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
  type UIMessageChunk,
} from "ai";
import {
  uiActInputSchema,
  type ProbeModelResult,
  type ProbeStatus,
} from "@repo/contracts";
import { z } from "zod";
import type { AiRegistryPort } from "../../../application/ports/outbound/ai-registry-port";
import type { CircuitBreakerPort } from "../../../application/ports/outbound/circuit-breaker-port";
import type {
  LlmGatewayPort,
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmStreamFailoverHandle,
  LlmStreamRequest,
} from "../../../application/ports/outbound/llm-gateway-port";
import type {
  CandidateSelectionInput,
  RoutedCandidate,
} from "../../../domain/entities/routing";
import {
  AgentValidationError,
  NoHealthyModelError,
} from "../../../domain/errors/agent-errors";
import { parseResetHeaderToSeconds } from "../../../domain/policies/rate-limit-policy";
import {
  DEFAULT_MAX_FAILOVER_ATTEMPTS,
  makeCooldownKey,
  planCrossProviderFailover,
  selectRoutedCandidates,
} from "../../../domain/policies/routing-policy";
import { DynamicLlmProviderFactory } from "./provider-factory";

export interface ModelResolverFn {
  (candidate: RoutedCandidate): Promise<LanguageModel>;
}

export interface SmartModelRouterDeps {
  readonly aiRegistry: AiRegistryPort;
  readonly circuitBreaker: CircuitBreakerPort;
  readonly providerFactory: DynamicLlmProviderFactory;
  readonly resolveModel?: ModelResolverFn;
  readonly maxFailoverAttempts?: number;
  readonly randomFn?: () => number;
}

function extractErrorMeta(error: unknown): {
  statusCode?: number;
  retryAfterSec?: number | null;
  message: string;
} {
  if (APICallError.isInstance(error)) {
    const retryAfterHeader =
      error.responseHeaders?.["retry-after"] ??
      error.responseHeaders?.["x-ratelimit-reset-tokens"] ??
      error.responseHeaders?.["x-ratelimit-reset"];
    return {
      statusCode: error.statusCode,
      retryAfterSec: parseResetHeaderToSeconds(retryAfterHeader),
      message: error.message,
    };
  }

  if (error instanceof Error) {
    const maybeStatus = (error as { statusCode?: unknown }).statusCode;
    const maybeRetryAfter = (error as { retryAfterSec?: unknown })
      .retryAfterSec;
    return {
      statusCode: typeof maybeStatus === "number" ? maybeStatus : undefined,
      retryAfterSec:
        typeof maybeRetryAfter === "number" ? maybeRetryAfter : null,
      message: error.message,
    };
  }

  return { message: String(error) };
}

function isUserVisibleChunk(chunk: UIMessageChunk): boolean {
  return (
    chunk.type === "text-delta" ||
    chunk.type === "reasoning-delta" ||
    chunk.type === "tool-input-start" ||
    chunk.type === "tool-input-delta" ||
    chunk.type === "tool-input-available" ||
    chunk.type === "tool-output-available" ||
    chunk.type === "file"
  );
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;

  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(
          candidate.slice(firstBrace, lastBrace + 1)
        ) as unknown;
        if (sliced && typeof sliced === "object" && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export class SmartModelRouter implements LlmGatewayPort {
  private readonly aiRegistry: AiRegistryPort;
  private readonly circuitBreaker: CircuitBreakerPort;
  private readonly providerFactory: DynamicLlmProviderFactory;
  private readonly resolveModel: ModelResolverFn;
  private readonly maxFailoverAttempts: number;
  private readonly randomFn: () => number;

  constructor(deps: SmartModelRouterDeps) {
    this.aiRegistry = deps.aiRegistry;
    this.circuitBreaker = deps.circuitBreaker;
    this.providerFactory = deps.providerFactory;
    this.maxFailoverAttempts =
      deps.maxFailoverAttempts ?? DEFAULT_MAX_FAILOVER_ATTEMPTS;
    this.randomFn = deps.randomFn ?? Math.random;
    this.resolveModel =
      deps.resolveModel ??
      (async (candidate) => {
        const apiKey = await this.aiRegistry.decryptCredentialKey(
          candidate.credential.id
        );
        return this.providerFactory.createLanguageModel({
          provider: candidate.provider,
          model: candidate.model,
          credential: candidate.credential,
          apiKey,
        });
      });
  }

  async selectCandidates(
    input: CandidateSelectionInput
  ): Promise<RoutedCandidate[]> {
    const [snapshot, activeCooldowns] = await Promise.all([
      this.aiRegistry.getSnapshot(),
      this.circuitBreaker.getActiveCooldowns(),
    ]);

    const cooldownSet = new Set(
      activeCooldowns.map((entry) =>
        makeCooldownKey(entry.credentialId, entry.modelId)
      )
    );

    return selectRoutedCandidates(snapshot, cooldownSet, input, this.randomFn);
  }

  async streamWithFailover(
    request: LlmStreamRequest
  ): Promise<LlmStreamFailoverHandle> {
    const allCandidates = await this.selectCandidates(request);
    const failoverPlan = planCrossProviderFailover(
      allCandidates,
      this.maxFailoverAttempts
    );

    if (failoverPlan.length === 0) {
      throw new NoHealthyModelError(
        `No healthy models available for profile "${request.taskProfile}" at ~${request.estimatedInputTokens} input tokens.`
      );
    }

    const uiChunkStream = createUIMessageStream({
      execute: async ({ writer }) => {
        let lastError: unknown = null;

        for (let attempt = 0; attempt < failoverPlan.length; attempt += 1) {
          if (request.abortSignal?.aborted) {
            return;
          }

          const candidate = failoverPlan[attempt]!;
          await this.circuitBreaker.recordTelemetry(
            candidate.provider.slug,
            candidate.model.modelId,
            "requests"
          );

          let emittedVisibleChunk = false;
          let activeReader: {
            cancel: (reason?: unknown) => Promise<void>;
          } | null = null;

          try {
            const languageModel = await this.resolveModel(candidate);
            let streamError: unknown = null;
            let capturedInputTokens = 0;
            let capturedOutputTokens = 0;
            const textPartsById = new Map<string, string>();
            const toolPartsByCallId = new Map<
              string,
              Record<string, unknown>
            >();
            const orderedPartRefs: Array<
              { kind: "text"; id: string } | { kind: "tool"; id: string }
            > = [];

            const trackChunk = (chunk: UIMessageChunk) => {
              const raw = chunk as Record<string, unknown>;
              if (chunk.type === "text-delta") {
                const id = String(raw.id ?? "text-0");
                if (!textPartsById.has(id)) {
                  textPartsById.set(id, "");
                  orderedPartRefs.push({ kind: "text", id });
                }
                textPartsById.set(
                  id,
                  (textPartsById.get(id) ?? "") + String(raw.delta ?? "")
                );
              } else if (chunk.type === "tool-input-available") {
                const callId = String(raw.toolCallId ?? "");
                const toolName = String(raw.toolName ?? "");
                if (callId && toolName) {
                  if (!toolPartsByCallId.has(callId)) {
                    orderedPartRefs.push({ kind: "tool", id: callId });
                  }
                  toolPartsByCallId.set(callId, {
                    type: `tool-${toolName}`,
                    toolCallId: callId,
                    state: "input-available",
                    input: raw.input,
                  });
                }
              } else if (chunk.type === "tool-output-available") {
                const callId = String(raw.toolCallId ?? "");
                const existing = toolPartsByCallId.get(callId);
                if (existing) {
                  toolPartsByCallId.set(callId, {
                    ...existing,
                    state: "output-available",
                    output: raw.output,
                  });
                }
              }
            };

            const buildCollectedParts = (): Record<string, unknown>[] => {
              const parts: Record<string, unknown>[] = [];
              for (const ref of orderedPartRefs) {
                if (ref.kind === "text") {
                  const text = textPartsById.get(ref.id) ?? "";
                  if (text.length > 0) {
                    parts.push({ type: "text", text });
                  }
                } else {
                  const toolPart = toolPartsByCallId.get(ref.id);
                  if (toolPart) {
                    parts.push(toolPart);
                  }
                }
              }
              return parts;
            };

            const resolvedMessages: ModelMessage[] = request.modelMessages
              ? (request.modelMessages as ModelMessage[])
              : (request.messages ?? []).map((m) => ({
                  role: m.role,
                  content: m.content,
                }));

            const result = streamText({
              model: languageModel,
              instructions: request.instructions,
              messages: resolvedMessages,
              tools: request.tools as ToolSet | undefined,
              ...(request.maxSteps && request.maxSteps > 1
                ? { stopWhen: stepCountIs(request.maxSteps) }
                : {}),
              maxOutputTokens:
                request.maxOutputTokens ?? candidate.model.maxOutputTokens,
              temperature: request.temperature,
              maxRetries: 0,
              abortSignal: request.abortSignal,
              onError: ({ error }) => {
                streamError = error;
              },
              onEnd: async (event) => {
                const usage = event.totalUsage;
                capturedInputTokens = usage?.inputTokens ?? 0;
                capturedOutputTokens = usage?.outputTokens ?? 0;
                if (request.onUsage) {
                  await request.onUsage({
                    providerSlug: candidate.provider.slug,
                    modelId: candidate.model.modelId,
                    inputTokens: capturedInputTokens,
                    outputTokens: capturedOutputTokens,
                  });
                }
              },
            });

            const uiStream = result.toUIMessageStream({
              sendReasoning: true,
              onError: (err) => {
                streamError = err;
                return err instanceof Error ? err.message : "Model stream error";
              },
            });

            const streamReader = uiStream.getReader();
            activeReader = streamReader;
            const preVisibleBuffer: UIMessageChunk[] = [];

            while (true) {
              const { value, done } = await streamReader.read();
              if (done) {
                if (!emittedVisibleChunk && streamError) {
                  throw streamError;
                }
                for (const buffered of preVisibleBuffer) {
                  trackChunk(buffered);
                  writer.write(buffered);
                }
                break;
              }

              if (!emittedVisibleChunk) {
                if (value.type === "error") {
                  throw streamError ?? new Error(value.errorText);
                }
                if (isUserVisibleChunk(value)) {
                  emittedVisibleChunk = true;
                  for (const buffered of preVisibleBuffer) {
                    trackChunk(buffered);
                    writer.write(buffered);
                  }
                  preVisibleBuffer.length = 0;
                  trackChunk(value);
                  writer.write(value);
                } else {
                  preVisibleBuffer.push(value);
                }
              } else {
                trackChunk(value);
                writer.write(value);
              }
            }

            if (request.onFinish) {
              await request.onFinish({
                providerSlug: candidate.provider.slug,
                modelId: candidate.model.modelId,
                inputTokens: capturedInputTokens,
                outputTokens: capturedOutputTokens,
                aborted: Boolean(request.abortSignal?.aborted),
                parts: buildCollectedParts(),
              });
            }

            return;
          } catch (error) {
            if (activeReader) {
              await activeReader.cancel().catch(() => {});
            }

            if (request.abortSignal?.aborted) {
              if (request.onFinish) {
                try {
                  await request.onFinish({
                    providerSlug: candidate.provider.slug,
                    modelId: candidate.model.modelId,
                    inputTokens: 0,
                    outputTokens: 0,
                    aborted: true,
                    parts: [],
                  });
                } catch {
                  // Ignore persistence errors during request cancellation
                }
              }
              return;
            }

            lastError = error;
            const meta = extractErrorMeta(error);
            await this.circuitBreaker.recordFailure({
              credentialId: candidate.credential.id,
              modelId: candidate.model.modelId,
              providerSlug: candidate.provider.slug,
              statusCode: meta.statusCode,
              retryAfterSec: meta.retryAfterSec,
            });

            // Once user-visible output has been written, never failover mid-sentence
            if (emittedVisibleChunk) {
              throw error;
            }

            const nextCandidate = failoverPlan[attempt + 1];
            if (nextCandidate) {
              await this.circuitBreaker.recordTelemetry(
                candidate.provider.slug,
                candidate.model.modelId,
                "failovers"
              );
              writer.write({
                type: "data-status",
                data: {
                  message: "Switching to fallback model...",
                  fromProvider: candidate.provider.slug,
                  toProvider: nextCandidate.provider.slug,
                },
              } as UIMessageChunk);
              continue;
            }

            throw error;
          }
        }

        if (lastError) {
          throw lastError;
        }
      },
      onError: (error) =>
        error instanceof Error
          ? error.message
          : "All configured AI model candidates failed.",
    });

    return {
      uiChunkStream: uiChunkStream as ReadableStream<unknown>,
      selectedCandidates: failoverPlan,
    };
  }

  async generateWithFailover(
    request: LlmGenerateRequest
  ): Promise<LlmGenerateResult> {
    const allCandidates = await this.selectCandidates(request);
    const failoverPlan = planCrossProviderFailover(
      allCandidates,
      this.maxFailoverAttempts
    );

    if (failoverPlan.length === 0) {
      throw new NoHealthyModelError(
        `No healthy models available for profile "${request.taskProfile}".`
      );
    }

    let lastError: unknown = null;

    for (let attempt = 0; attempt < failoverPlan.length; attempt += 1) {
      const candidate = failoverPlan[attempt]!;
      await this.circuitBreaker.recordTelemetry(
        candidate.provider.slug,
        candidate.model.modelId,
        "requests"
      );

      try {
        const languageModel = await this.resolveModel(candidate);
        const result = await generateText({
          model: languageModel,
          ...(request.instructions
            ? { instructions: request.instructions }
            : {}),
          prompt: request.prompt,
          maxOutputTokens:
            request.maxOutputTokens ?? candidate.model.maxOutputTokens,
          temperature: request.temperature,
          maxRetries: 0,
          abortSignal: request.abortSignal,
        });

        return {
          text: result.text,
          providerSlug: candidate.provider.slug,
          modelId: candidate.model.modelId,
          credentialId: candidate.credential.id,
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          failoverCount: attempt,
        };
      } catch (error) {
        if (request.abortSignal?.aborted) {
          throw error;
        }
        lastError = error;
        const meta = extractErrorMeta(error);
        await this.circuitBreaker.recordFailure({
          credentialId: candidate.credential.id,
          modelId: candidate.model.modelId,
          providerSlug: candidate.provider.slug,
          statusCode: meta.statusCode,
          retryAfterSec: meta.retryAfterSec,
        });

        if (attempt + 1 < failoverPlan.length) {
          await this.circuitBreaker.recordTelemetry(
            candidate.provider.slug,
            candidate.model.modelId,
            "failovers"
          );
          continue;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new NoHealthyModelError("All failover candidates failed.");
  }

  async probeModel(params: {
    modelRowId: string;
    credentialId?: string;
    abortSignal?: AbortSignal;
  }): Promise<ProbeModelResult> {
    const target = await this.aiRegistry.getModelTarget(
      params.modelRowId,
      params.credentialId
    );
    if (!target) {
      throw new AgentValidationError(
        `AI model "${params.modelRowId}" was not found.`
      );
    }

    const probedAtMs = Date.now();
    const credential = target.credentials[0] ?? null;
    if (!credential) {
      return {
        modelRowId: target.model.id,
        providerSlug: target.provider.slug,
        modelId: target.model.modelId,
        credentialId: null,
        status: "failed",
        latencyMs: 0,
        httpOk: false,
        structuredJsonOk: false,
        toolCallingOk: false,
        clientToolSchemaOk: false,
        errorSummary:
          "No enabled platform credential slot is configured for this provider.",
        probedAtMs,
      };
    }

    const candidate: RoutedCandidate = {
      ruleId: "probe",
      taskProfile: "fast_router",
      priority: 1,
      provider: target.provider,
      model: target.model,
      credential,
    };

    const startMs = Date.now();
    let httpOk = false;
    let structuredJsonOk = false;
    let toolCallingOk = false;
    let clientToolSchemaOk = false;
    let errorSummary: string | undefined;

    try {
      const languageModel = await this.resolveModel(candidate);
      const probeSignal =
        params.abortSignal ?? AbortSignal.timeout(20_000);

      // Stage 1 & 2: HTTP 200 latency + Structured JSON compliance
      const jsonCheck = await generateText({
        model: languageModel,
        instructions:
          'Reply with valid JSON only matching {"ok":true,"echo":"folio-probe"} and nothing else.',
        prompt: "Return the probe confirmation JSON.",
        maxOutputTokens: 64,
        temperature: 0,
        maxRetries: 0,
        abortSignal: probeSignal,
      });

      httpOk = true;
      const parsedJson = extractFirstJsonObject(jsonCheck.text);
      structuredJsonOk =
        parsedJson !== null &&
        parsedJson.ok === true &&
        parsedJson.echo === "folio-probe";

      // Stage 3: Real Tool-Calling + Client-Tool Schema Compliance (`ui_act`)
      if (target.model.supportsTools) {
        try {
          const toolCheck = await generateText({
            model: languageModel,
            instructions:
              'You MUST invoke the ui_act tool with exactly one step: ref "Priority", action "setValue", args ["high"]. Do not answer with plain text.',
            prompt: "Set Priority to high using ui_act.",
            tools: {
              ui_act: tool({
                description:
                  "Stage a safe UI control action on a labeled Folio interface element.",
                inputSchema: uiActInputSchema,
              }),
              probe_ping: tool({
                description: "Secondary diagnostic ping tool.",
                inputSchema: z.object({
                  nonce: z.string().min(1),
                }),
              }),
            },
            toolChoice: { type: "tool", toolName: "ui_act" },
            maxOutputTokens: 512,
            temperature: 0,
            maxRetries: 0,
            abortSignal: probeSignal,
          });

          const uiActCall = toolCheck.toolCalls.find(
            (call) => call.toolName === "ui_act"
          );
          if (uiActCall) {
            toolCallingOk = true;
            const schemaValidation = uiActInputSchema.safeParse(
              uiActCall.input
            );
            clientToolSchemaOk = schemaValidation.success;
          } else {
            errorSummary =
              "Model responded to HTTP 200 but did not emit a valid ui_act tool call.";
          }
        } catch (toolErr) {
          errorSummary =
            toolErr instanceof Error
              ? `Tool probe failed: ${toolErr.message}`
              : "Tool probe failed.";
        }
      }
    } catch (err) {
      errorSummary =
        err instanceof Error ? err.message : "Provider request failed.";
    }

    const latencyMs = Math.max(1, Date.now() - startMs);
    let status: ProbeStatus;
    if (!httpOk) {
      status = "failed";
    } else if (target.model.supportsTools && (!toolCallingOk || !clientToolSchemaOk)) {
      status = "no_tools";
    } else {
      status = "healthy";
    }

    return {
      modelRowId: target.model.id,
      providerSlug: target.provider.slug,
      modelId: target.model.modelId,
      credentialId: credential.id,
      status,
      latencyMs,
      httpOk,
      structuredJsonOk,
      toolCallingOk,
      clientToolSchemaOk,
      ...(errorSummary ? { errorSummary } : {}),
      probedAtMs,
    };
  }

  bustProviderCache(): void {
    this.providerFactory.bustCache();
  }
}
