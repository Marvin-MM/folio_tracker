import { dbConnection } from "@repo/db";
import { createAgentApp } from "./adapters/inbound/http-elysia/app";
import { JoseJwtVerifier } from "./adapters/outbound/auth/jose-jwt-verifier";
import { NodeSha256Hasher } from "./adapters/outbound/crypto/node-sha256-hasher";
import { LocalOnnxEmbeddingAdapter } from "./adapters/outbound/embeddings/local-onnx-embedding-adapter";
import { TursoVectorSearchAdapter } from "./adapters/outbound/persistence/turso-vector-search-adapter";
import { HealthService } from "./application/services/health-service";
import { IndexEntityService } from "./application/services/index-entity-service";
import { SearchVectorsService } from "./application/services/search-vectors-service";

export function buildProductionAgentApp() {
  const embeddings = new LocalOnnxEmbeddingAdapter();
  const vectorStore = new TursoVectorSearchAdapter(dbConnection.client);
  const hasher = new NodeSha256Hasher();
  const tokenVerifier = new JoseJwtVerifier();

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

  const app = createAgentApp({
    tokenVerifier,
    indexEntity,
    searchVectors,
    healthCheck,
  });

  return { app, embeddings };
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
