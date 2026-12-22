import "@repo/db/bootstrap-env";
import { asSchema, convertToModelMessages, type ToolSet, type UIMessage } from "ai";
import { db, dbConnection } from "@repo/db";
import { DrizzleUserRepository } from "@repo/core/dal/user-repository";
import { UserPreferencesService } from "@repo/core/services/user-preferences-service";
import { createAgentApp } from "./adapters/inbound/http-elysia/app";
import { JoseJwtVerifier, resolveAgentAccountRole } from "./adapters/outbound/auth/jose-jwt-verifier";
import { NodeSha256Hasher } from "./adapters/outbound/crypto/node-sha256-hasher";
import { LocalOnnxEmbeddingAdapter } from "./adapters/outbound/embeddings/local-onnx-embedding-adapter";
import {
  DynamicLlmProviderFactory,
  SmartModelRouter,
} from "./adapters/outbound/llm";
import { TursoAgentThreadRepository } from "./adapters/outbound/persistence/turso-agent-thread-repository";
import { TursoAiRegistryAdapter } from "./adapters/outbound/persistence/turso-ai-registry-adapter";
import { TursoVectorSearchAdapter } from "./adapters/outbound/persistence/turso-vector-search-adapter";
import {
  RedisCircuitBreakerAdapter,
  RedisQuotaAdapter,
} from "./adapters/outbound/redis";
import {
  GroqPromptGuardAdapter,
  SearxngWebResearchAdapter,
} from "./adapters/outbound/research";
import { WorkspaceToolFactory } from "./adapters/outbound/workspace/tool-factory";
import { TursoProposalUnitOfWork } from "./adapters/outbound/workspace/proposal-unit-of-work";
import { WorkspaceAcidAdapter } from "./adapters/outbound/workspace/workspace-acid-adapter";
import { BustRegistryCacheService } from "./application/services/bust-registry-cache-service";
import { ContextCompactorService } from "./application/services/context-compactor-service";
import { HealthService } from "./application/services/health-service";
import { IndexEntityService } from "./application/services/index-entity-service";
import { ManageCircuitBreakersService } from "./application/services/manage-circuit-breakers-service";
import { ProbeModelService } from "./application/services/probe-model-service";
import { ProposalLifecycleService } from "./application/services/proposal-lifecycle-service";
import { RunAgentTurnUseCase } from "./application/services/run-agent-turn-use-case";
import { LlmScopeClassifierAdapter } from "./adapters/outbound/llm/llm-scope-classifier-adapter";
import { SearchVectorsService } from "./application/services/search-vectors-service";
import { ThreadService } from "./application/services/thread-service";

export function buildProductionAgentApp() {
  const embeddings = new LocalOnnxEmbeddingAdapter();
  const vectorStore = new TursoVectorSearchAdapter(dbConnection.client);
  const hasher = new NodeSha256Hasher();
  const userRepo = new DrizzleUserRepository(db);
  const userPreferences = new UserPreferencesService(userRepo);
  const tokenVerifier = new JoseJwtVerifier({
    resolveAccount: async (id) => {
      const account = await userRepo.getById(id);
      if (!account) return null;
      return {
        ...account,
        role: resolveAgentAccountRole(account),
      };
    },
  });

  const aiRegistry = new TursoAiRegistryAdapter({ database: db });
  const threadRepo = new TursoAgentThreadRepository(db);
  const workspace = new WorkspaceAcidAdapter({ database: db });
  const circuitBreaker = new RedisCircuitBreakerAdapter();
  const quota = new RedisQuotaAdapter();
  const providerFactory = new DynamicLlmProviderFactory({ circuitBreaker });
  const llmGateway = new SmartModelRouter({
    aiRegistry,
    circuitBreaker,
    providerFactory,
  });
  const promptGuard = new GroqPromptGuardAdapter({ llmGateway });
  const webResearch = new SearxngWebResearchAdapter({ promptGuard });

  const indexEntity = new IndexEntityService({
    embeddings,
    vectorStore,
    hasher,
  });
  const searchVectors = new SearchVectorsService({
    embeddings,
    vectorStore,
    indexEntity,
  });
  const healthCheck = new HealthService({
    vectorStore,
    embeddings,
  });
  const probeModel = new ProbeModelService({
    llmGateway,
    aiRegistry,
  });
  const manageCircuitBreakers = new ManageCircuitBreakersService(
    circuitBreaker
  );
  const bustRegistryCache = new BustRegistryCacheService({
    aiRegistry,
    llmGateway,
  });

  const proposals = new ProposalLifecycleService(new TursoProposalUnitOfWork(db), indexEntity);
  const toolFactory = new WorkspaceToolFactory({
    workspace,
    proposals,
    threadRepo,
    searchVectors,
    webResearch,
    promptGuard,
    quota,
    aiRegistry,
  });
  const compactor = new ContextCompactorService({
    threadRepo,
    llmGateway,
  });
  const runAgentTurn = new RunAgentTurnUseCase({
    threadRepo,
    aiRegistry,
    quota,
    llmGateway,
    promptGuard,
    toolFactory,
    compactor,
    scopeClassifier: new LlmScopeClassifierAdapter(llmGateway),
    estimateToolTokens: async (tools) => {
      const definitions = await Promise.all(Object.entries(tools as ToolSet).map(
        async ([name, tool]) => ({
          name,
          description: tool.description,
          parameters: await asSchema(tool.inputSchema).jsonSchema,
        }),
      ));
      return Math.ceil(JSON.stringify(definitions).length / 4);
    },
    convertMessages: async (uiMessages) =>
      convertToModelMessages(uiMessages as unknown as Array<Omit<UIMessage, "id">>),
  });
  const threads = new ThreadService(threadRepo);

  const app = createAgentApp({
    tokenVerifier,
    indexEntity,
    searchVectors,
    healthCheck,
    probeModel,
    manageCircuitBreakers,
    bustRegistryCache,
    runAgentTurn,
    proposals,
    threads,
    saveAssistantAutoApply: async (userId, checked) =>
      (await userPreferences.updatePreferences(userId, { assistantAutoApply: checked })).assistantAutoApply,
  });

  return {
    app,
    embeddings,
    llmGateway,
    promptGuard,
    webResearch,
    quota,
    circuitBreaker,
    runAgentTurn,
    proposals,
    threads,
    toolFactory,
    workspace,
  };
}

if (import.meta.main) {
  const port = Number(process.env.AGENT_API_PORT ?? "4000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("AGENT_API_PORT must be a valid TCP port.");
  const { app, embeddings } = buildProductionAgentApp();

  await dbConnection.pragmasReady;

  if (process.env.AGENT_WARMUP_EMBEDDINGS === "1") {
    void embeddings.warmup().catch((error: unknown) => {
      console.warn(
        "Background ONNX embedding warmup failed:",
        error instanceof Error ? error.message : "Unknown error"
      );
    });
  }

  app.listen({ port, maxRequestBodySize: 2 * 1024 * 1024 });
  console.log(`Folio agent-api listening on http://localhost:${port}`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 25_000);
    deadline.unref();
    try {
      await app.stop(false);
      dbConnection.client.close();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
