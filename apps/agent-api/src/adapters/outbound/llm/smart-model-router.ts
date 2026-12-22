import {
  APICallError,
  createUIMessageStream,
  generateText,
  ToolChoiceViolationError,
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
import { DalError } from "@repo/core/dal/errors";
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
  AgentDomainError,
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
  readonly silentModelMs?: number;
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

// Retry after local reads only. UI continuations, external research and proposals
// can have observable effects and must never be run again by failover.
const RETRYABLE_LOOKUP_TOOLS = new Set([
  "getWorkspaceSnapshot", "getWorkspaceAnalytics", "readWorkspace", "findWritableProjects", "findWritableNotes", "findWritableHabits", "findWritableReminders", "findAssignableMembers",
  "resolveLocalTimes", "getTasks", "findWritableTasks", "getHabitsForDate", "getHabitMonthSummary",
  "semanticSearchWorkspace", "findOwnedOperations", "getHabitAnalyticsRange", "getHabitCircleStatus", "listOperationRuns",
]);

/** A model that stays silent this long before showing anything is passed over while another one is available. */
const SILENT_MODEL_MS = 12_000;

/** Rejects when `read` takes longer than `ms`, so a stalled provider cannot hold a turn. */
async function readWithin<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("The model did not respond in time."), { name: "TimeoutError" })), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads the drawer draws by itself; their result is previewed before the model writes a word. */
const SELF_RENDERING_READS = new Set(["getWorkspaceAnalytics", "readWorkspace", "getHabitAnalyticsRange"]);

const LOOKUP_STATUS_LABELS: Record<string, string> = {
  getWorkspaceSnapshot: "Reading workspace overview…",
  getWorkspaceAnalytics: "Calculating workspace metrics…",
  readWorkspace: "Reading workspace records…",
  findWritableProjects: "Checking your projects…",
  findWritableNotes: "Checking your notes…",
  findWritableTasks: "Checking your tasks…",
  findWritableHabits: "Checking your habits…",
  findWritableReminders: "Checking your reminders…",
  findAssignableMembers: "Checking project members…",
  resolveLocalTimes: "Resolving local times…",
  getTasks: "Loading tasks…",
  getHabitsForDate: "Loading today's habits…",
  getHabitMonthSummary: "Reading habit history…",
  semanticSearchWorkspace: "Searching workspace…",
  findOwnedOperations: "Checking your operations…",
  getHabitAnalyticsRange: "Analyzing your habit history…",
  readNote: "Reading your note…",
  getHabitCircleStatus: "Checking your Habit Circle…",
  listOperationRuns: "Checking your Operation runs…",
};

function safeModelError(error: unknown): string {
  return error instanceof AgentDomainError || error instanceof DalError
    ? error.message
    : "The model could not complete the request.";
}

function safeProbeError(error: unknown): string {
  const { statusCode } = extractErrorMeta(error);
  if (statusCode !== undefined) return `The provider returned HTTP ${statusCode}.`;
  if (ToolChoiceViolationError.isInstance(error)) return "The model did not make the required tool call.";
  if (error instanceof Error && error.name === "TimeoutError") return "The provider probe timed out.";
  return safeModelError(error);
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
  private readonly silentModelMs: number;
  private readonly randomFn: () => number;

  constructor(deps: SmartModelRouterDeps) {
    this.aiRegistry = deps.aiRegistry;
    this.circuitBreaker = deps.circuitBreaker;
    this.providerFactory = deps.providerFactory;
    this.maxFailoverAttempts =
      deps.maxFailoverAttempts ?? DEFAULT_MAX_FAILOVER_ATTEMPTS;
    this.silentModelMs = deps.silentModelMs ?? SILENT_MODEL_MS;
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
          const attemptController = new AbortController();
          const attemptSignal = request.abortSignal
            ? AbortSignal.any([request.abortSignal, attemptController.signal]) : attemptController.signal;
          await this.circuitBreaker.recordTelemetry(
            candidate.provider.slug,
            candidate.model.modelId,
            "requests"
          );

          let emittedVisibleChunk = false;
          let finished = false;
          let inputTokens = 0;
          let outputTokens = 0;
          let collectParts: () => Record<string, unknown>[] = () => [];
          let activeReader: {
            cancel: (reason?: unknown) => Promise<void>;
          } | null = null;
          const finishAttempt = async (failed: boolean, aborted: boolean) => {
            if (finished) return;
            finished = true;
            try {
              await request.onFinish?.({
                providerSlug: candidate.provider.slug,
                modelId: candidate.model.modelId,
                inputTokens,
                outputTokens,
                aborted,
                failed,
                parts: collectParts(),
              });
            } catch {
              console.warn("Agent stream completion could not be recorded.");
            }
          };

          try {
            const languageModel = await this.resolveModel(candidate);
            let streamError: unknown = null;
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
              } else if (chunk.type === "tool-input-available" || chunk.type === "tool-input-error") {
                const callId = String(raw.toolCallId ?? "");
                const toolName = String(raw.toolName ?? "");
                if (callId && toolName) {
                  if (!toolPartsByCallId.has(callId)) {
                    orderedPartRefs.push({ kind: "tool", id: callId });
                  }
                  toolPartsByCallId.set(callId, {
                    type: `tool-${toolName}`,
                    toolCallId: callId,
                    state: chunk.type === "tool-input-error" ? "output-error" : "input-available",
                    input: raw.input,
                    ...(chunk.type === "tool-input-error" ? { errorText: raw.errorText } : {}),
                  });
                }
              } else if (chunk.type === "tool-output-available" || chunk.type === "tool-output-error") {
                const callId = String(raw.toolCallId ?? "");
                const existing = toolPartsByCallId.get(callId);
                if (existing) {
                  toolPartsByCallId.set(callId, {
                    ...existing,
                    ...(chunk.type === "tool-output-error"
                      ? { state: "output-error", errorText: raw.errorText }
                      : { state: "output-available", output: raw.output }),
                  });
                }
              }
            };

            collectParts = (): Record<string, unknown>[] => {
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

            const stepHasProposal = (
              step: { toolResults: ReadonlyArray<{ output: unknown }> } | undefined
            ) =>
              step?.toolResults.some(
                ({ output }) => output != null && typeof output === "object" && "proposalId" in output
              ) ?? false;

            const result = streamText({
              model: languageModel,
              instructions: request.instructions,
              messages: resolvedMessages,
              tools: request.tools as ToolSet | undefined,
              prepareStep: ({ stepNumber, steps }) => {
                if (steps.some((step) => stepHasProposal(step))) {
                  return { toolChoice: "none" };
                }
                return stepNumber === 0 && request.firstTool
                  ? { toolChoice: { type: "tool", toolName: request.firstTool } }
                  : undefined;
              },
              stopWhen: [
                stepCountIs((request.maxSteps ?? 1) + 1),
                ({ steps }) =>
                  steps.length >= 2 && stepHasProposal(steps.at(-2)),
              ],
              maxOutputTokens:
                request.maxOutputTokens ?? candidate.model.maxOutputTokens,
              temperature: request.temperature,
              maxRetries: 0,
              abortSignal: attemptSignal,
              timeout: { totalMs: 90_000, chunkMs: 35_000 },
              onError: ({ error }) => {
                streamError = error;
              },
              onEnd: async (event) => {
                const usage = event.totalUsage;
                inputTokens = usage?.inputTokens ?? 0;
                outputTokens = usage?.outputTokens ?? 0;
                if (request.onUsage) {
                  await request.onUsage({
                    providerSlug: candidate.provider.slug,
                    modelId: candidate.model.modelId,
                    inputTokens,
                    outputTokens,
                  });
                }
              },
            });

            const uiStream = result.toUIMessageStream({
              sendReasoning: false,
              onError: safeModelError,
            });

            const streamReader = uiStream.getReader();
            activeReader = streamReader;
            const preVisibleBuffer: UIMessageChunk[] = [];
            const lookupCalls = new Set<string>();
            const previewableCalls = new Map<string, string>();

            while (true) {
              // Only before anything is visible: after that a switch would restart the answer mid-sentence.
              const canSwitch = !emittedVisibleChunk && failoverPlan[attempt + 1] !== undefined;
              const { value, done } = canSwitch ? await readWithin(streamReader.read(), this.silentModelMs) : await streamReader.read();
              if (done) {
                if (!emittedVisibleChunk && streamError) {
                  throw streamError;
                }
                for (const buffered of preVisibleBuffer) {
                  trackChunk(buffered);
                  writer.write(buffered);
                }
                if (!request.abortSignal?.aborted && collectParts().length === 0) {
                  throw new Error("The model returned an empty response.");
                }
                break;
              }
              if (value.type === "error") streamError ??= new Error(value.errorText);

              if (!emittedVisibleChunk) {
                if (value.type === "error") {
                  throw streamError ?? new Error(value.errorText);
                }
                if (value.type === "tool-input-available" && RETRYABLE_LOOKUP_TOOLS.has(value.toolName)) {
                  lookupCalls.add(value.toolCallId);
                  if (SELF_RENDERING_READS.has(value.toolName)) previewableCalls.set(value.toolCallId, value.toolName);
                  const statusLabel = LOOKUP_STATUS_LABELS[value.toolName];
                  if (statusLabel) {
                    writer.write({
                      type: "data-status",
                      transient: true,
                      data: { message: statusLabel },
                    } as UIMessageChunk);
                  }
                }
                const previewTool = value.type === "tool-output-available" ? previewableCalls.get(value.toolCallId) : undefined;
                if (previewTool && value.type === "tool-output-available") {
                  // Transient on purpose: another model can still take over without leaving a duplicate chart.
                  writer.write({
                    type: "data-live-read",
                    transient: true,
                    data: { toolName: previewTool, output: value.output },
                  } as UIMessageChunk);
                }
                const commitsResponse = value.type === "text-delta" && value.delta.length > 0 || value.type === "file" ||
                  ((value.type === "tool-input-available" || value.type === "tool-output-available") &&
                    !lookupCalls.has(value.toolCallId));
                if (commitsResponse) {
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

            if (streamError && !request.abortSignal?.aborted) {
              const meta = extractErrorMeta(streamError);
              await this.circuitBreaker.recordFailure({
                credentialId: candidate.credential.id,
                modelId: candidate.model.modelId,
                providerSlug: candidate.provider.slug,
                statusCode: meta.statusCode,
                retryAfterSec: meta.retryAfterSec,
              }).catch(() => {});
            }
            await finishAttempt(Boolean(streamError), Boolean(request.abortSignal?.aborted));

            return;
          } catch (error) {
            attemptController.abort();
            if (activeReader) {
              await activeReader.cancel().catch(() => {});
            }

            if (request.abortSignal?.aborted) {
              await finishAttempt(false, true);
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
            }).catch(() => {});

            // Once user-visible output has been written, never failover mid-sentence
            if (emittedVisibleChunk) {
              await finishAttempt(true, false);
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
                transient: true,
                data: {
                  message: "Still working on it…",
                  fromProvider: candidate.provider.slug,
                  toProvider: nextCandidate.provider.slug,
                },
              } as UIMessageChunk);
              continue;
            }

            await finishAttempt(true, false);
            throw error;
          }
        }

        if (lastError) {
          throw lastError;
        }
      },
      onError: safeModelError,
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
    let toolRequestFailed = false;
    let errorSummary: string | undefined;

    try {
      const languageModel = await this.resolveModel(candidate);
      const probeSignal =
        params.abortSignal
          ? AbortSignal.any([params.abortSignal, AbortSignal.timeout(20_000)])
          : AbortSignal.timeout(20_000);
      // Reasoning tokens share the provider's output budget with the visible answer.
      const maxOutputTokens = Math.min(1_024, target.model.maxOutputTokens);

      // Stage 1 & 2: HTTP 200 latency + Structured JSON compliance
      const jsonCheck = await generateText({
        model: languageModel,
        instructions:
          'Reply with valid JSON only matching {"ok":true,"echo":"folio-probe"} and nothing else.',
        prompt: "Return the probe confirmation JSON.",
        maxOutputTokens,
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
            maxOutputTokens,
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
            if (!clientToolSchemaOk) errorSummary = "The model emitted ui_act with invalid arguments.";
          } else {
            errorSummary =
              "Model responded to HTTP 200 but did not emit a valid ui_act tool call.";
          }
        } catch (toolErr) {
          toolRequestFailed = !ToolChoiceViolationError.isInstance(toolErr);
          errorSummary =
            toolErr instanceof Error
              ? `Tool probe failed: ${safeProbeError(toolErr)}`
              : "Tool probe failed.";
        }
      }
    } catch (err) {
      errorSummary =
        safeProbeError(err);
    }

    const latencyMs = Math.max(1, Date.now() - startMs);
    let status: ProbeStatus;
    if (!httpOk || toolRequestFailed) {
      status = "failed";
    } else if (target.model.supportsTools && (!toolCallingOk || !clientToolSchemaOk)) {
      status = "no_tools";
    } else if (target.model.supportsStructuredOutput && !structuredJsonOk) {
      status = "failed";
      errorSummary ??= "The model did not return the expected JSON confirmation.";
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
