import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import path from "node:path";
import * as schema from "@repo/db/schema";
import { TursoAgentThreadRepository } from "../../adapters/outbound/persistence/turso-agent-thread-repository";
import { TursoProposalUnitOfWork } from "../../adapters/outbound/workspace/proposal-unit-of-work";
import { WorkspaceAcidAdapter } from "../../adapters/outbound/workspace/workspace-acid-adapter";
import { WorkspaceToolFactory } from "../../adapters/outbound/workspace/tool-factory";
import { ProposalLifecycleService } from "../../application/services/proposal-lifecycle-service";
import { ContextCompactorService } from "../../application/services/context-compactor-service";
import { RunAgentTurnUseCase, type ScopeGuardSecurityEvent } from "../../application/services/run-agent-turn-use-case";
import type { AiRegistryPort } from "../../application/ports/outbound/ai-registry-port";
import type { LlmGatewayPort, LlmStreamRequest } from "../../application/ports/outbound/llm-gateway-port";
import type { PromptGuardPort } from "../../application/ports/outbound/prompt-guard-port";
import type { QuotaPort } from "../../application/ports/outbound/quota-port";
import type { ScopeClassifierPort } from "../../application/ports/outbound/scope-classifier-port";
import type { WebResearchPort } from "../../application/ports/outbound/web-research-port";
import type { WorkspaceToolFactoryContext } from "../../application/ports/outbound/workspace-gateway-port";

export const MIGRATIONS_DIR = path.resolve(__dirname, "../../../../../packages/db/drizzle");

export async function execTool<T = unknown>(toolObj: unknown, args: Record<string, unknown>): Promise<T> {
  const fn = (toolObj as { execute?: (a: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<T> })?.execute;
  if (!fn) throw new Error("Tool has no execute handler");
  return fn(args, { toolCallId: "test-call", messages: [] });
}

export const safePromptGuard: PromptGuardPort = {
  screenUntrustedText: async (text, sourceLabel) => ({
    status: "safe",
    quarantined: false,
    safeContent: text,
    sourceLabel,
    confidenceScore: 0,
    reason: "safe",
  }),
};

export const aiRegistry: AiRegistryPort = {
  getSnapshot: async () => ({
    providers: [],
    credentials: [],
    models: [],
    routingRules: [],
    quotaPolicy: { dailyStandardTurns: 500, dailyResearchRuns: 50, maxStepsPerTurn: 8, maxOutputTokensPerTurn: 4096 },
  }),
  getModelTarget: async () => null,
  decryptCredentialKey: async () => "test-key",
  recordModelProbeResult: async () => {},
  bustCache: () => {},
};

export const quota: QuotaPort = {
  consumeOrThrow: async (input) => ({
    allowed: true, bucket: input.bucket, used: 1, remaining: input.limit - 1, limit: input.limit, resetAtMs: Date.now() + 86_400_000,
  }),
  getUsage: async (input) => ({
    allowed: true, bucket: input.bucket, used: 0, remaining: input.limit, limit: input.limit, resetAtMs: Date.now() + 86_400_000,
  }),
};

export function makeWebResearch(documents: Array<{ title: string; finalUrl: string; safeExcerpt: string; quarantined?: boolean }> = []): WebResearchPort {
  return {
    search: async () => [],
    fetchAndExtract: async () => {
      throw new Error("unused");
    },
    researchQuery: async (query) => ({
      query,
      hits: [],
      documents: documents.map((document) => ({ quarantined: false, ...document })) as never,
      quarantinedCount: documents.filter((document) => document.quarantined).length,
    }),
  };
}

/** Records every model request; replies with a fixed assistant text. */
export function makeRecordingGateway(reply = "Done.") {
  const requests: LlmStreamRequest[] = [];
  const gateway: LlmGatewayPort = {
    streamWithFailover: async (request) => {
      requests.push(request);
      await request.onFinish?.({
        parts: [{ type: "text", text: reply }],
        providerSlug: "mock",
        modelId: "mock-1",
        inputTokens: 10,
        outputTokens: 5,
        aborted: false,
      });
      return {
        selectedCandidates: [],
        uiChunkStream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "start", messageId: "m1" });
            controller.enqueue({ type: "text-start", id: "t1" });
            for (const word of reply.split(/(?<= )/)) controller.enqueue({ type: "text-delta", id: "t1", delta: word });
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({ type: "finish", finishReason: "stop" });
            controller.close();
          },
        }),
      };
    },
    generateWithFailover: async () => {
      throw new Error("unused");
    },
    probeModel: async () => {
      throw new Error("unused");
    },
    selectCandidates: async () => [],
    bustProviderCache: () => {},
  };
  return { gateway, requests };
}

export interface HarnessOptions {
  readonly promptGuard?: PromptGuardPort;
  readonly webResearch?: WebResearchPort;
}

export function createPandaHarness(options: HarnessOptions = {}) {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client, { schema });
  const workspace = new WorkspaceAcidAdapter({ database: db });
  const threadRepo = new TursoAgentThreadRepository(db);
  const proposals = new ProposalLifecycleService(new TursoProposalUnitOfWork(db));
  const toolFactory = new WorkspaceToolFactory({
    workspace,
    proposals,
    threadRepo,
    searchVectors: { execute: async () => [] },
    webResearch: options.webResearch ?? makeWebResearch(),
    promptGuard: options.promptGuard ?? safePromptGuard,
    quota,
    aiRegistry,
  });

  const tools = (input: Omit<WorkspaceToolFactoryContext, "nowIso" | "userTimezone"> & { userTimezone?: string }) =>
    toolFactory.createToolsForTurn({ userTimezone: "UTC", nowIso: new Date().toISOString(), ...input }) as Record<string, unknown>;

  const turnUseCase = (gateway: LlmGatewayPort, extra: { scopeClassifier?: ScopeClassifierPort; events?: ScopeGuardSecurityEvent[] } = {}) =>
    new RunAgentTurnUseCase({
      threadRepo,
      aiRegistry,
      quota,
      llmGateway: gateway,
      promptGuard: options.promptGuard ?? safePromptGuard,
      toolFactory,
      compactor: new ContextCompactorService({ threadRepo, llmGateway: gateway }),
      estimateToolTokens: async () => 100,
      convertMessages: async (messages) => messages,
      scopeClassifier: extra.scopeClassifier,
      onSecurityEvent: (event) => extra.events?.push(event),
    });

  return {
    client,
    db,
    workspace,
    threadRepo,
    proposals,
    toolFactory,
    tools,
    turnUseCase,
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_DIR }),
    close: () => client.close(),
  };
}

export function textOf(chunks: readonly unknown[]): string {
  return chunks
    .filter((chunk): chunk is { type: string; delta: string } =>
      typeof chunk === "object" && chunk !== null && (chunk as { type?: unknown }).type === "text-delta")
    .map((chunk) => chunk.delta)
    .join("");
}
