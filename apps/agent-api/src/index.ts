import "@repo/db/bootstrap-env";
import { convertToModelMessages, type UIMessage } from "ai";
import { db, dbConnection } from "@repo/db";
import { createAgentApp } from "./adapters/inbound/http-elysia/app";
import { JoseJwtVerifier } from "./adapters/outbound/auth/jose-jwt-verifier";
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
import { WorkspaceAcidAdapter } from "./adapters/outbound/workspace/workspace-acid-adapter";
import { BustRegistryCacheService } from "./application/services/bust-registry-cache-service";
import { ContextCompactorService } from "./application/services/context-compactor-service";
import { HealthService } from "./application/services/health-service";
import { IndexEntityService } from "./application/services/index-entity-service";
import { ManageCircuitBreakersService } from "./application/services/manage-circuit-breakers-service";
import { ProbeModelService } from "./application/services/probe-model-service";
import { ProposalLifecycleService } from "./application/services/proposal-lifecycle-service";
import { RunAgentTurnUseCase } from "./application/services/run-agent-turn-use-case";
import { SearchVectorsService } from "./application/services/search-vectors-service";
import { ThreadService } from "./application/services/thread-service";

export function buildProductionAgentApp() {
  const embeddings = new LocalOnnxEmbeddingAdapter();
  const vectorStore = new TursoVectorSearchAdapter(dbConnection.client);
  const hasher = new NodeSha256Hasher();
  const tokenVerifier = new JoseJwtVerifier();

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

  const toolFactory = new WorkspaceToolFactory({
    workspace,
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
    convertMessages: async (uiMessages) =>
      convertToModelMessages(uiMessages as unknown as Array<Omit<UIMessage, "id">>),
  });
  const proposals = new ProposalLifecycleService({
    threadRepo,
    workspace,
    indexEntity,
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
  const port = Number.parseInt(process.env.AGENT_API_PORT ?? "4000", 10);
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

  app.listen(port);
  console.log(`Folio agent-api listening on http://localhost:${port}`);
}
