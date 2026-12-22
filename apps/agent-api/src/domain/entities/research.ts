export type PromptGuardStatus =
  | "safe"
  | "quarantined"
  | "fallback_sanitized";

export interface PromptGuardVerdict {
  readonly status: PromptGuardStatus;
  readonly sourceLabel: string;
  readonly confidenceScore: number | null;
  readonly reason: string;
  readonly safeContent: string;
  readonly quarantined: boolean;
  /** Deterministic fallback rules that matched (present only when Prompt Guard was unavailable). */
  readonly matchedRules?: readonly string[];
}

export interface WebSearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly engine: string;
}

export interface ExtractedWebDocument {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly bytesFetched: number;
  readonly safeExcerpt: string;
  readonly guardStatus: PromptGuardStatus;
  readonly quarantined: boolean;
}

export interface WebResearchResult {
  readonly query: string;
  readonly hits: readonly WebSearchHit[];
  readonly documents: readonly ExtractedWebDocument[];
  readonly quarantinedCount: number;
}
