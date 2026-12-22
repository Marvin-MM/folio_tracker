import type {
  AgentChatRequest,
  ObservedUiChange,
  PageContext,
} from "@repo/contracts";
import { ScopeGuardNoticeSchema, WorkspaceReadResultSchema, type ScopeGuardNotice } from "@repo/contracts";
import { AgentConflictError, AgentNotFoundError, AgentValidationError } from "../../domain/errors/agent-errors";
import { wrapUntrustedData } from "../../domain/policies/prompt-guard-policy";
import {
  buildFullAgentInstructions,
  estimateTokenCountFromText,
  getTaskRequestRequirements,
  isHabitRangeAnalyticsQuestion,
  isSimpleTabNavigation,
  selectReplyVisualModes,
  selectToolsForTurn,
  selectTaskProfile,
} from "../../domain/policies/prompt-policy";
import { OUTPUT_HEADROOM_TOKENS } from "../../domain/policies/routing-policy";
import { createJargonScrubTransform, scrubAssistantParts } from "../../domain/policies/response-language-policy";
import { describeWorkspaceAnalytics, describeWorkspaceRead } from "../../domain/policies/read-narration-policy";
import { createStreamedUiTransform, materializeStreamedUi } from "../../domain/policies/streamed-ui-policy";
import { createTextPacingTransform } from "../../domain/policies/text-pacing-policy";
import { createTurnEvidence } from "../../domain/policies/turn-evidence";
import { buildScopeGuardNotice, classifyTurnScope, resolveScopePivotReply } from "../../domain/policies/scope-guard-policy";
import { continueWorkspaceInventory, isWorkspaceInventoryFollowup, parseWorkspaceAnalyticsQuestion, parseWorkspaceInventoryQuestion, wantsWorkspaceFacts } from "../../domain/policies/workspace-read-policy";
import type { AiRegistryPort } from "../ports/outbound/ai-registry-port";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";
import type { LlmGatewayPort } from "../ports/outbound/llm-gateway-port";
import type { PromptGuardPort } from "../ports/outbound/prompt-guard-port";
import type { QuotaPort } from "../ports/outbound/quota-port";
import type { ScopeClassifierPort } from "../ports/outbound/scope-classifier-port";
import type { WorkspaceToolFactoryPort } from "../ports/outbound/workspace-gateway-port";
import type { ContextCompactorService } from "./context-compactor-service";

const MAX_UI_CONTINUATIONS = 3;

export type UiToModelMessageConverter = (
  uiMessages: readonly Record<string, unknown>[]
) => Promise<readonly unknown[]>;

export interface RunAgentTurnInput {
  readonly userId: string;
  readonly userTimezone: string;
  readonly request: AgentChatRequest;
  readonly abortSignal?: AbortSignal;
}

export interface RunAgentTurnOutput {
  readonly threadId: string;
  readonly uiChunkStream: ReadableStream<unknown>;
}

export interface RunAgentTurnUseCaseDeps {
  readonly threadRepo: AgentThreadRepositoryPort;
  readonly aiRegistry: AiRegistryPort;
  readonly quota: QuotaPort;
  readonly llmGateway: LlmGatewayPort;
  readonly promptGuard: PromptGuardPort;
  readonly toolFactory: WorkspaceToolFactoryPort;
  readonly compactor: ContextCompactorService;
  readonly estimateToolTokens: (tools: Record<string, unknown>) => Promise<number>;
  readonly convertMessages: UiToModelMessageConverter;
  /** Optional small-model tie-breaker for turns the deterministic scope guard cannot decide. */
  readonly scopeClassifier?: ScopeClassifierPort;
  readonly onSecurityEvent?: (event: ScopeGuardSecurityEvent) => void;
}

export interface ScopeGuardSecurityEvent {
  readonly event: "agent.scope_guard.blocked";
  readonly category: "out_of_scope" | "adversarial_injection";
  readonly rule: string;
  readonly source: string;
  readonly threadId: string;
  readonly timestamp: string;
}

function extractMessageText(message: Record<string, unknown>): string {
  const parts = message.parts;
  if (Array.isArray(parts)) {
    const texts: string[] = [];
    for (const part of parts) {
      if (
        part &&
        typeof part === "object" &&
        (part as Record<string, unknown>).type === "text" &&
        typeof (part as Record<string, unknown>).text === "string"
      ) {
        texts.push(String((part as Record<string, unknown>).text));
      }
    }
    if (texts.length > 0) return texts.join("\n").trim();
  }
  if (typeof message.content === "string") {
    return message.content.trim();
  }
  return "";
}

function readParts(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === "object")
    : [];
}

function isClientTool(part: Record<string, unknown>): boolean {
  return part.type === "tool-ui_snapshot" || part.type === "tool-ui_query" || part.type === "tool-ui_act";
}

function getPersistedParts(partsJson: string) {
  try {
    return readParts(JSON.parse(partsJson));
  } catch {
    return [];
  }
}

function hasOneRequestedTab(output: unknown, text: string): boolean {
  if (!output || typeof output !== "object" || !("controls" in output) || !Array.isArray(output.controls)) return false;
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const request = ` ${normalize(text)} `;
  let matches = 0;
  for (const control of output.controls) {
    if (control?.component !== "tabs" || control.disabled || !Array.isArray(control.items)) continue;
    for (const item of control.items) {
      if (typeof item?.label !== "string" || typeof item.value !== "string") continue;
      const labels = [item.value, item.label.replace(/\s+\d+$/, "")].map(normalize).filter(Boolean);
      if (labels.some((label) => request.includes(` ${label} tab `))) matches++;
    }
  }
  return matches === 1;
}

function deriveThreadTitle(text: string, pageContext?: PageContext): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length > 0) {
    return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
  }
  if (pageContext?.viewKind) {
    return `Workspace · ${pageContext.viewKind}`;
  }
  return "New conversation";
}

export class RunAgentTurnUseCase {
  private readonly deps: RunAgentTurnUseCaseDeps;

  constructor(deps: RunAgentTurnUseCaseDeps) {
    this.deps = deps;
  }

  async execute(input: RunAgentTurnInput): Promise<RunAgentTurnOutput> {
    const { userId, request, abortSignal } = input;
    const timezone = input.userTimezone;
    const nowIso = new Date().toISOString();
    const latest = request.messages.at(-1);
    const isRetry = Boolean(request.retryLastTurn);
    const isContinuation = !isRetry && latest?.role === "assistant";
    let submittedText = latest?.role === "user" ? extractMessageText(latest) : "";
    if (isRetry && !request.threadId) {
      throw new AgentValidationError("Choose a thread to retry.");
    }
    if ((!isContinuation && !isRetry && (!submittedText || submittedText.length > 8_000)) ||
      (isContinuation && !request.threadId)) {
      throw new AgentValidationError("Send one user message of up to 8,000 characters or reply to a pending UI tool.");
    }

    const repo = this.deps.threadRepo;
    let thread = request.threadId ? await repo.getThreadForUser(userId, request.threadId) : null;
    if (request.threadId && !thread) {
      throw new AgentNotFoundError("Conversation thread not found.");
    }

    const registry = await this.deps.aiRegistry.getSnapshot();
    if (!isContinuation) {
      await this.deps.quota.consumeOrThrow({
        userId,
        bucket: "standard_turn",
        limit: registry.quotaPolicy.dailyStandardTurns,
      });
    }

    if (isRetry && thread) {
      const existingMessages = await repo.listMessagesForThread(userId, thread.id, 32);
      const retryUserIdx = existingMessages.findLastIndex((m) => m.role === "user");
      if (retryUserIdx < 0) {
        throw new AgentValidationError("No previous message found to retry.");
      }
      const trailing = existingMessages.slice(retryUserIdx + 1);
      const hasAppliedAction = trailing.some((m) =>
        getPersistedParts(m.partsJson).some((part) => {
          if (part.type === "system_event" && part.event === "proposal_executed") return true;
          const output = part.output;
          return Boolean(
            output && typeof output === "object" && "status" in output && (output as { status?: unknown }).status === "executed"
          );
        })
      );
      if (hasAppliedAction) {
        throw new AgentConflictError("The last turn already applied workspace changes and cannot be retried.");
      }
      if (repo.deleteMessageForUser) {
        for (const msg of trailing) {
          if (msg.role === "assistant") {
            await repo.deleteMessageForUser({ userId, threadId: thread.id, messageId: msg.id });
          }
        }
      }
      submittedText = extractMessageText({ parts: getPersistedParts(existingMessages[retryUserIdx]!.partsJson) });
      if (!submittedText) {
        throw new AgentValidationError("No previous user prompt found to retry.");
      }
    }

    if (!thread) {
      thread = await repo.createThread({
        userId,
        title: deriveThreadTitle(submittedText, request.pageContext),
        lastRoute: request.pageContext?.route ?? null,
      });
    }

    if (!isContinuation && !isRetry) {
      await repo.appendMessage({
        threadId: thread.id,
        userId,
        role: "user",
        parts: [{ type: "text", text: submittedText }],
        status: "completed",
      });
    }

    // ── Pre-flight scope gate: out-of-scope and adversarial turns never reach the tool loop ──
    let acceptedPivot: string | null = null;
    if (!isContinuation) {
      const recent = request.threadId ? await repo.listMessagesForThread(userId, thread.id, 8) : [];
      const priorAssistant = recent.findLast(({ role }) => role === "assistant");
      const priorParts = getPersistedParts(priorAssistant?.partsJson ?? "[]");
      const priorNotice = ScopeGuardNoticeSchema.safeParse(priorParts.find((part) => part.type === "data-scope-guard")?.data);
      acceptedPivot = resolveScopePivotReply(submittedText, priorNotice.success ? priorNotice.data : null);
      if (acceptedPivot) {
        submittedText = acceptedPivot;
      } else {
        const awaitingUserReply = priorParts.some((part) =>
          part.type === "text" && typeof part.text === "string" && /\?\s*$/.test(part.text.trim()));
        const hasPendingProposal = priorParts.some((part) => {
          const output = part.output;
          return Boolean(output && typeof output === "object" && "proposalId" in output &&
            (output as { status?: unknown }).status === "pending");
        });
        let scope = classifyTurnScope(submittedText, { awaitingUserReply, hasPendingProposal });
        if (scope.needsModelCheck && this.deps.scopeClassifier) {
          const verdict = await this.deps.scopeClassifier.classify(submittedText, { userId, abortSignal });
          if (verdict === "out_of_scope" || verdict === "adversarial_injection") {
            scope = { ...scope, category: verdict, source: "model", reason: `model_${verdict}` };
          }
        }
        if (scope.category === "out_of_scope" || scope.category === "adversarial_injection") {
          const notice = buildScopeGuardNotice(scope.category, submittedText);
          (this.deps.onSecurityEvent ?? ((event) => console.warn(JSON.stringify(event))))({
            event: "agent.scope_guard.blocked",
            category: scope.category,
            rule: scope.reason,
            source: scope.source,
            threadId: thread.id,
            timestamp: new Date().toISOString(),
          });
          return this.respondWithScopeNotice(userId, thread.id, notice, abortSignal);
        }
      }
    }

    let inventory = !isContinuation ? parseWorkspaceInventoryQuestion(submittedText) : null;
    const analytics = !inventory && !isContinuation ? parseWorkspaceAnalyticsQuestion(submittedText) : null;
    let inventoryProjectId = request.pageContext?.activeProjectId ?? undefined;
    if (!inventory && !isContinuation && request.threadId && isWorkspaceInventoryFollowup(submittedText)) {
      const history = await repo.listMessagesForThread(userId, thread.id, 32);
      const previous = history.findLast(({ role }) => role === "assistant");
      for (const part of getPersistedParts(previous?.partsJson ?? "[]").reverse()) {
        const data = part.type === "data-workspace-read" ? part.data : part.type === "tool-readWorkspace" ? part.output : undefined;
        const result = WorkspaceReadResultSchema.safeParse(data);
        if (!result.success) continue;
        inventory = continueWorkspaceInventory(submittedText, result.data);
        if (!inventory) continue;
        if (inventory.scope === "project" && !/\bthis project\b/i.test(submittedText)) {
          inventoryProjectId = result.data.scopeProjectId;
        }
        break;
      }
    }
    if (inventory || analytics) {
      let parts: Record<string, unknown>[];
      try {
        const context = {
          verifiedUserId: userId, userTimezone: timezone,
          activeProjectId: inventoryProjectId,
        };
        // Lead with a written answer; the records and chart support it.
        if (inventory) {
          const data = await this.deps.toolFactory.readWorkspace(inventory, context);
          parts = [{ type: "text", text: describeWorkspaceRead(data) }, { type: "data-workspace-read", data }];
        } else {
          const data = await this.deps.toolFactory.readAnalytics(analytics!, context);
          parts = [{ type: "text", text: describeWorkspaceAnalytics(data) }, { type: "data-workspace-analytics", data }];
        }
      } catch (error) {
        if (!(error instanceof AgentNotFoundError || error instanceof AgentValidationError)) throw error;
        parts = [{ type: "text", text: error.message }];
      }
      abortSignal?.throwIfAborted();
      const message = await repo.appendMessage({ threadId: thread.id, userId, role: "assistant", parts, status: "completed" });
      return {
        threadId: thread.id,
        uiChunkStream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "start", messageId: message.id });
            for (const part of parts) {
              if (part.type === "text") {
                controller.enqueue({ type: "text-start", id: message.id });
                controller.enqueue({ type: "text-delta", id: message.id, delta: part.text });
                controller.enqueue({ type: "text-end", id: message.id });
              } else {
                controller.enqueue(part);
              }
            }
            controller.enqueue({ type: "finish", finishReason: "stop" });
            controller.close();
          },
        }),
      };
    }

    const persisted = await repo.listMessagesForThread(userId, thread.id, 32);
    const conversation = persisted.filter((message) => message.role === "user" || message.role === "assistant");
    const last = conversation.at(-1);
    const lastUserIndex = conversation.findLastIndex((message) => message.role === "user");
    const returnedUiResults = conversation.slice(lastUserIndex + 1)
      .filter((message) => message.role === "assistant")
      .filter((message) => getPersistedParts(message.partsJson)
        .some((part) => isClientTool(part) && part.state === "output-available")).length;
    const continuationParts: Record<string, unknown>[] = [];
    let hasTabTarget = false;
    let claimUi: (() => Promise<boolean>) | undefined;
    let restorePendingUi: (() => Promise<boolean>) | undefined;
    let finalUiResponse = isContinuation && returnedUiResults === MAX_UI_CONTINUATIONS - 1;
    if (isContinuation) {
      if (lastUserIndex < 0 || returnedUiResults >= MAX_UI_CONTINUATIONS) {
        throw new AgentConflictError("The browser tool limit for this turn was reached.");
      }
      if (!last || last.role !== "assistant" || last.status !== "completed") {
        throw new AgentConflictError("The conversation has no pending UI tool.");
      }
      const stored = getPersistedParts(last.partsJson);
      if (stored.some((part) => {
        const value = part.output;
        return part.state === "output-available" && value != null &&
          typeof value === "object" && "proposalId" in value;
      })) throw new AgentConflictError("This turn already has a proposal to review.");
      const pending = stored.filter((part) => isClientTool(part) && part.state === "input-available");
      const submittedParts = readParts(latest?.parts);
      const outputs = pending.map((part) =>
        submittedParts.find((submitted) => submitted.type === part.type &&
          submitted.toolCallId === part.toolCallId && submitted.state === "output-available"),
      );
      if (!outputs.length || outputs.some((output) => !output)) {
        throw new AgentConflictError("The conversation has no matching pending UI tool result.");
      }
      for (const [index, part] of pending.entries()) {
        const output = outputs[index]?.output;
        const serialized = (JSON.stringify(output) ?? "null").slice(0, 4_000);
        const source = "visible-page-ui";
        const verdict = await this.deps.promptGuard.screenUntrustedText(serialized, source, abortSignal);
        if (part.type === "tool-ui_snapshot" && verdict.status === "safe") {
          const latestUserText = extractMessageText({ parts: getPersistedParts(conversation[lastUserIndex]!.partsJson) });
          hasTabTarget ||= hasOneRequestedTab(output, latestUserText);
        }
        continuationParts.push({
          ...part,
          state: "output-available",
          output: verdict?.quarantined
            ? "The UI result was withheld because it contained suspicious instructions."
            : verdict.safeContent,
        });
      }
      const completed = stored.map((part) =>
        continuationParts.find((result) => result.toolCallId === part.toolCallId) ?? part);
      claimUi = () => repo.completeUiToolMessage({
        userId, threadId: thread.id, messageId: last.id,
        previousPartsJson: last.partsJson, parts: completed,
      });
      restorePendingUi = () => repo.completeUiToolMessage({
        userId, threadId: thread.id, messageId: last.id,
        previousPartsJson: JSON.stringify(completed), parts: stored,
      });
    }

    const { rollingSummary, compactedThrough } = isContinuation
      ? { rollingSummary: thread.rollingSummary, compactedThrough: undefined }
      : await this.deps.compactor.compactIfNeeded({ userId, thread, messages: persisted, abortSignal });
    const latestUser = conversation.findLast((message) => message.role === "user");
    const lastUserText = submittedText || (latestUser
      ? extractMessageText({ parts: getPersistedParts(latestUser.partsJson) })
      : "");
    const simpleTabNavigation = isSimpleTabNavigation(lastUserText);
    if (simpleTabNavigation && continuationParts.some((part) => part.type === "tool-ui_act")) finalUiResponse = true;
    const threadProposals = await repo.listProposalsForThread(userId, thread.id).catch(() => []);
    const proposalsById = new Map(threadProposals.map((item) => [item.id, item]));
    const extractAffectedEntities = (
      proposalId: string,
      executionObj?: unknown,
    ): Array<{ entityType: string; id: string; title?: string; action?: string }> => {
      if (executionObj && typeof executionObj === "object" && "affectedEntities" in executionObj) {
        const list = (executionObj as { affectedEntities?: unknown }).affectedEntities;
        if (Array.isArray(list) && list.length > 0) {
          return list as Array<{ entityType: string; id: string; title?: string; action?: string }>;
        }
      }
      const record = proposalsById.get(proposalId);
      const rawAfter = record?.actionLog?.afterSnapshotJson;
      if (!rawAfter) return [];
      try {
        const snap = JSON.parse(rawAfter) as Record<string, unknown>;
        if (Array.isArray(snap.affectedEntities) && snap.affectedEntities.length > 0) {
          return snap.affectedEntities as Array<{ entityType: string; id: string; title?: string; action?: string }>;
        }
        const entities: Array<{ entityType: string; id: string }> = [];
        const collect = (s: Record<string, unknown>) => {
          if (typeof s.projectId === "string") entities.push({ entityType: "project", id: s.projectId });
          if (Array.isArray(s.createdTaskIds)) for (const id of s.createdTaskIds) if (typeof id === "string") entities.push({ entityType: "task", id });
          if (Array.isArray(s.updatedTaskIds)) for (const id of s.updatedTaskIds) if (typeof id === "string") entities.push({ entityType: "task", id });
          if (typeof s.createdNoteId === "string") entities.push({ entityType: "note", id: s.createdNoteId });
          if (typeof s.updatedNoteId === "string") entities.push({ entityType: "note", id: s.updatedNoteId });
          if (typeof s.createdHabitId === "string") entities.push({ entityType: "habit", id: s.createdHabitId });
          if (typeof s.updatedHabitId === "string") entities.push({ entityType: "habit", id: s.updatedHabitId });
          if (typeof s.createdOperationId === "string") entities.push({ entityType: "operation", id: s.createdOperationId });
          if (typeof s.operationId === "string") entities.push({ entityType: "operation", id: s.operationId });
          if (typeof s.reminderId === "string") entities.push({ entityType: "reminder", id: s.reminderId });
          if (Array.isArray(s.createdReminderIds)) for (const id of s.createdReminderIds) if (typeof id === "string") entities.push({ entityType: "reminder", id });
          if (Array.isArray(s.actions)) {
            for (const sub of s.actions) {
              if (sub && typeof sub === "object" && "afterSnapshot" in sub && sub.afterSnapshot && typeof sub.afterSnapshot === "object") {
                collect(sub.afterSnapshot as Record<string, unknown>);
              }
            }
          }
        };
        collect(snap);
        return entities;
      } catch {
        return [];
      }
    };

    const previousAssistant = conversation.slice(0, lastUserIndex).findLast(({ role }) => role === "assistant");
    const priorProposalId = previousAssistant && getPersistedParts(previousAssistant.partsJson).flatMap((part) => {
      const output = part.output;
      return output !== null && typeof output === "object" && "proposalId" in output && typeof output.proposalId === "string"
        ? [output.proposalId] : [];
    }).at(-1);
    const liveProposal = priorProposalId ? (proposalsById.get(priorProposalId) ?? await repo.getProposalForUser(userId, priorProposalId)) : null;

    const priorProposalTypes: string[] = [];
    if (liveProposal && (liveProposal.status === "executed" || liveProposal.status === "pending")) {
      priorProposalTypes.push(liveProposal.proposalType);
      try {
        const parsedPayload = JSON.parse(liveProposal.payloadJson) as { proposalType?: string; changes?: Array<{ kind?: string }> };
        if (parsedPayload.proposalType === "workspace.bundle" && Array.isArray(parsedPayload.changes)) {
          for (const c of parsedPayload.changes) {
            if (typeof c.kind === "string") priorProposalTypes.push(c.kind);
          }
        }
      } catch {
        // Ignore malformed legacy payload JSON
      }
    }

    const checkpoint = compactedThrough ?? thread.compactedUpToMessageId;
    const start = checkpoint ? persisted.findIndex(({ id }) => id === checkpoint) + 1 : 0;
    const activeUserIndex = persisted.findIndex(({ id }) => id === latestUser?.id);
    const recentStart = activeUserIndex >= 0 ? Math.min(start, activeUserIndex) : start;
    const continuationEnd = isContinuation ? persisted.findLastIndex(({ id }) => id === last?.id) + 1 : undefined;
    const windowedMessages = persisted.slice(recentStart, continuationEnd).flatMap((message, offset) => {
      const isCurrentTurn = activeUserIndex >= 0 && recentStart + offset > activeUserIndex;
      const stored = getPersistedParts(message.partsJson);
      const current = isContinuation && message.id === last?.id ? stored.map((part) =>
        continuationParts.find((result) => result.toolCallId === part.toolCallId) ?? part) : stored;
      const parts = current.flatMap<Record<string, unknown>>((part) => {
        if (finalUiResponse && simpleTabNavigation && isCurrentTurn && message.id !== last?.id) return [];
        if (part.type === "text" && typeof part.text === "string") {
          if (finalUiResponse && message.id === last?.id) return [];
          return [{ type: "text", text: part.text.slice(0, message.id === latestUser?.id ? 8_000 : 1_600) }];
        }
        if (part.type === "system_event" && typeof part.text === "string") {
          return [{ type: "text", text: wrapUntrustedData(part.text.slice(0, 300), "workspace-action-result") }];
        }
        if (part.type === "data-visual-report" && part.data) {
          // Lets follow-ups like "make that a line chart" refer to what was drawn.
          return [{ type: "text", text: wrapUntrustedData(JSON.stringify(part.data).slice(0, 1_600), "prior-chart") }];
        }
        const output = part.output;
        if (part.state !== "output-available" || !part.type || output === undefined) return [];
        if (output && typeof output === "object" && "proposalId" in output) {
          const proposal = output as Record<string, unknown>;
          const pid = String(proposal.proposalId);
          const matchedRecord = proposalsById.get(pid);
          const entities = extractAffectedEntities(pid, proposal.execution);
          const facts = {
            type: proposal.proposalType,
            status: matchedRecord?.status ?? (liveProposal && liveProposal.id === pid ? liveProposal.status : proposal.status),
            summary: proposal.summary,
            ...(entities.length > 0 ? { entities } : {}),
            payload: proposal.payload,
          };
          return [{ type: "text", text: wrapUntrustedData(JSON.stringify(facts).slice(0, 3_200), "prior-proposal") }];
        }
        if (!isContinuation || !isCurrentTurn) return [];
        if (!finalUiResponse && message.id === last?.id && isClientTool(part)) return [part];
        const data = isClientTool(part) && typeof output === "string"
          ? output : wrapUntrustedData(JSON.stringify(output).slice(0, 4_000), "current-turn-tool");
        const timing = finalUiResponse && message.id === last?.id ? "Final" : "Previous";
        return [{ type: "text", text: `${timing} ${String(part.type).slice(5)} result: ${data}` }];
      });
      return parts.length
        ? [{ id: message.id, role: finalUiResponse && message.id === last?.id
          ? "user" : message.role === "system" ? "assistant" : message.role, parts }]
        : [];
    });
    const firstUser = windowedMessages.findIndex((message) => message.role === "user");
    const consolidated: typeof windowedMessages = [];
    for (const message of windowedMessages.slice(Math.max(0, firstUser))) {
      const previous = consolidated.at(-1);
      if (previous?.role === message.role) previous.parts.push(...message.parts);
      else consolidated.push(message);
    }
    const modelMessages = await this.deps.convertMessages(consolidated);

    const requestsClarification = (partsJson: string) => getPersistedParts(partsJson)
      .some((part) => part.type === "text" && typeof part.text === "string" &&
        /\?|\b(?:please (?:confirm|choose|specify|provide)|which (?:one|project|task|note|habit))\b/i.test(part.text));
    const awaitingClarification = previousAssistant && requestsClarification(previousAssistant.partsJson);
    const priorProposal = liveProposal?.status === "pending" && liveProposal.expiresAt > Date.now();
    const followup = awaitingClarification || (priorProposal && /^(?:actually|instead|also|make it|change it|set it|use)\b/i.test(lastUserText));
    const priorRequests: string[] = [];
    if (followup && lastUserText.length <= 180) {
      let cursor = lastUserIndex;
      for (let i = 0; i < 3; i++) {
        cursor = conversation.findLastIndex(({ role }, index) => index < cursor && role === "user");
        if (cursor < 0) break;
        priorRequests.unshift(extractMessageText({ parts: getPersistedParts(conversation[cursor]!.partsJson) }).slice(0, 1_600));
        const previous = conversation.slice(0, cursor).findLast(({ role }) => role === "assistant");
        if (!previous || !requestsClarification(previous.partsJson)) break;
      }
    }
    const priorIntent = priorRequests.filter(Boolean).join("\n");
    const routingText = priorIntent ? `${priorIntent}\n${lastUserText}` : lastUserText;
    const evidence = createTurnEvidence();
    const visualModes = selectReplyVisualModes(routingText);
    let tools = selectToolsForTurn(this.deps.toolFactory.createToolsForTurn({
      evidence,
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: timezone,
      nowIso,
      userText: lastUserText,
      requestedScopeText: routingText,
      approvalMode: isContinuation ? "review" : request.approvalMode,
      activeProjectId: request.pageContext?.activeProjectId ?? undefined,
      activeEntityId: request.pageContext?.activeEntityId ?? undefined,
      abortSignal,
    }), routingText, request.pageContext, priorProposalTypes);
    if (finalUiResponse) {
      tools = Object.fromEntries(Object.entries(tools).filter(([name]) => !name.startsWith("ui_")));
    }
    const pivotDirective = acceptedPivot
      ? `\nThe user just accepted your earlier offer. Do exactly this now: ${JSON.stringify(acceptedPivot)}`
      : "";
    const activeModeDirective = !isContinuation && request.approvalMode === "auto"
      ? "\nAuto apply is enabled (CURRENT MODE: AUTO MODE / Full Access). Execute clear requested workspace changes directly using the normal proposal tools — the server applies them automatically and returns status \"executed\" (even if earlier turns in this chat ran in Review Mode). Do not ask the user to click Approve when the tool returned status \"executed\"; confirm concisely what was applied and note that Undo is available. Operations are always saved strictly as Private Drafts for the user to open in Builder and publish."
      : "\nCURRENT MODE: REVIEW MODE. Proposals you prepare wait for the user's explicit approval before taking effect (even if earlier turns in this chat ran in Auto Mode). Never claim a pending proposal has already been applied; concisely summarize what is ready for review.";
    const instructions = buildFullAgentInstructions({
      nowIso,
      userTimezone: timezone,
      pageContext: request.pageContext ?? null,
      rollingSummary,
      // Only send labels for a requested UI interaction.
      recentUiChanges: tools.ui_act ? (request.recentUiChanges ?? []).slice(-4)
        .map(({ valuePreview: _value, ...change }): ObservedUiChange => ({ ...change, valuePreview: null })) : [],
      enabledTools: new Set(Object.keys(tools)),
      visualModes: finalUiResponse ? undefined : visualModes,
    }) + activeModeDirective + pivotDirective + (finalUiResponse
      ? "\nBrowser inspection is finished. Use the final observation for the outcome. A successful ui_act is newer than any earlier snapshot. If the action did not run and the requested value is not observed, say it was not confirmed. Workspace search results cannot confirm a UI action."
      : "");

    const estimatedInputTokens = estimateTokenCountFromText(instructions) +
      estimateTokenCountFromText(JSON.stringify(modelMessages)) +
      await this.deps.estimateToolTokens(tools);
    const taskProfile = selectTaskProfile({ userText: routingText, pageContext: request.pageContext, estimatedInputTokens });

    const activeThreadId = thread.id;
    const maxSteps = Math.max(
      1,
      Math.min(10, registry.quotaPolicy.maxStepsPerTurn)
    );

    // The provider bills the prompt again after each lookup, including the latest results.
    const taskRequirements = getTaskRequestRequirements(routingText);
    const taskLookups = tools.proposeTaskActions
      ? Number(taskRequirements.project || taskRequirements.assign) +
        Number(taskRequirements.assign) + Number(Boolean(tools.resolveLocalTimes)) + Number(Boolean(tools.findWritableTasks))
      : 0;
    const workspaceLookups = Math.max(
      taskLookups,
      tools.proposeWorkspaceBundle
        ? ["findWritableProjects", "findWritableTasks", "findWritableNotes", "findAssignableMembers", "resolveLocalTimes"]
          .filter((name) => tools[name]).length
        : 0,
      tools.findWritableTasks ? 1 : 0,
      tools.proposeOperationRevision ? 2 : 0,
      tools.proposeNoteUpdate || tools.proposeHabitCheckIn || tools.proposeProjectChange ? 1 : 0,
      tools.researchOperationTopic || tools.getTasks || tools.semanticSearchWorkspace || tools.getWorkspaceAnalytics || tools.readWorkspace ? 1 : 0,
    );
    const expectedSteps = Math.min(maxSteps, workspaceLookups + 1);
    const expectedResultTokens = tools.researchOperationTopic ? 3_000 : tools.readWorkspace ? 750 : 450;
    const requiresWorkspaceRead = !isContinuation && tools.readWorkspace && !tools.getWorkspaceAnalytics && !tools.ui_snapshot &&
      !Object.keys(tools).some((name) => name.startsWith("propose")) && (visualModes.widget || wantsWorkspaceFacts(lastUserText) &&
      /\b(?:projects?|tasks?|notes?|reminders?|habits?|operations?|blueprints?|workspace)\b/i.test(lastUserText));
    // An interactive view about habits starts from the habit history, like any habit question.
    const startsFromHabitHistory = tools.getHabitAnalyticsRange &&
      (isHabitRangeAnalyticsQuestion(routingText) || visualModes.widget && /\b(?:habits?|streaks?|check[- ]?ins?)\b/i.test(routingText));
    abortSignal?.throwIfAborted();
    if (claimUi && !(await claimUi())) throw new AgentConflictError("The UI tool result was already accepted.");
    const streamHandle = await this.deps.llmGateway.streamWithFailover({
      expectedInputTokensPerMinute: workspaceLookups
        ? estimatedInputTokens * expectedSteps + OUTPUT_HEADROOM_TOKENS +
          expectedResultTokens * expectedSteps * (expectedSteps - 1) / 2
        : undefined,
      taskProfile,
      estimatedInputTokens,
      requireTools: Object.keys(tools).length > 0,
      allowPromptLogging: false,
      userId,
      instructions,
      modelMessages,
      tools,
      firstTool: simpleTabNavigation && tools.ui_snapshot
        ? !isContinuation ? "ui_snapshot" : hasTabTarget && tools.ui_act ? "ui_act" : undefined
        : !isContinuation && startsFromHabitHistory ? "getHabitAnalyticsRange"
        : requiresWorkspaceRead ? "readWorkspace" : tools.getWorkspaceAnalytics && Object.keys(tools).length === 1
          ? "getWorkspaceAnalytics" : undefined,
      maxSteps,
      abortSignal,
      onFinish: async (summary) => {
        if (summary.parts.length === 0 && !summary.aborted && !summary.failed) {
          return;
        }
        await this.deps.threadRepo
          .appendMessage({
            threadId: activeThreadId,
            userId,
            role: "assistant",
            parts:
              summary.parts.length > 0
                ? scrubAssistantParts(materializeStreamedUi(summary.parts, evidence, visualModes))
                : [{ type: "text", text: "" }],
            modelUsed: summary.modelId,
            providerUsed: summary.providerSlug,
            inputTokens: summary.inputTokens,
            outputTokens: summary.outputTokens,
            status: summary.aborted ? "aborted" : summary.failed ? "failed" : "completed",
          })
          .catch(() => console.warn("Agent response could not be persisted."));
      },
    }).catch(async (error: unknown) => {
      await restorePendingUi?.().catch(() => false);
      throw error;
    });

    return {
      threadId: activeThreadId,
      // Charts and widgets leave the text as typed parts first; the remaining prose is then
      // scrubbed (last line of defense for the no-jargon contract). Storage does the same in onFinish.
      uiChunkStream: streamHandle.uiChunkStream
        .pipeThrough(createStreamedUiTransform(evidence, { expected: visualModes }))
        .pipeThrough(createJargonScrubTransform())
        .pipeThrough(createTextPacingTransform()),
    };
  }

  private async respondWithScopeNotice(
    userId: string,
    threadId: string,
    notice: ScopeGuardNotice,
    abortSignal?: AbortSignal,
  ): Promise<RunAgentTurnOutput> {
    abortSignal?.throwIfAborted();
    const message = await this.deps.threadRepo.appendMessage({
      threadId,
      userId,
      role: "assistant",
      parts: [{ type: "text", text: notice.message }, { type: "data-scope-guard", data: notice }],
      status: "completed",
    });
    return {
      threadId,
      uiChunkStream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "start", messageId: message.id });
          controller.enqueue({ type: "text-start", id: message.id });
          controller.enqueue({ type: "text-delta", id: message.id, delta: notice.message });
          controller.enqueue({ type: "text-end", id: message.id });
          controller.enqueue({ type: "data-scope-guard", data: notice });
          controller.enqueue({ type: "finish", finishReason: "stop" });
          controller.close();
        },
      }),
    };
  }

}
