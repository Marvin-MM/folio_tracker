import type {
  ExtractedWebDocument,
  WebResearchResult,
  WebSearchHit,
} from "../../../domain/entities/research";

export interface WebResearchPort {
  search(
    query: string,
    options?: { maxResults?: number; abortSignal?: AbortSignal }
  ): Promise<WebSearchHit[]>;

  fetchAndExtract(
    url: string,
    abortSignal?: AbortSignal
  ): Promise<ExtractedWebDocument>;

  researchQuery(
    query: string,
    options?: { maxResults?: number; abortSignal?: AbortSignal }
  ): Promise<WebResearchResult>;
}
