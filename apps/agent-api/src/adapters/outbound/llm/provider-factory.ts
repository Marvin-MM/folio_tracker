import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import type { CircuitBreakerPort } from "../../../application/ports/outbound/circuit-breaker-port";
import type {
  AiCredentialEntity,
  AiModelEntity,
  AiProviderEntity,
} from "../../../domain/entities/routing";
import {
  evaluateProactiveThrottle,
  parseRateLimitHeaders,
} from "../../../domain/policies/rate-limit-policy";

const PROVIDER_CACHE_TTL_MS = 30_000;

export interface ProviderFactoryConfig {
  readonly circuitBreaker: CircuitBreakerPort;
  readonly baseFetch?: typeof fetch;
  readonly openRouterReferer?: string;
  readonly openRouterTitle?: string;
  readonly cacheTtlMs?: number;
}

/**
 * Wraps outbound `fetch` calls to inspect provider rate-limit headers on every
 * response and proactively write Redis cooldowns before hitting 429s.
 */
export function createRateLimitAwareFetch(params: {
  readonly baseFetch: typeof fetch;
  readonly circuitBreaker: CircuitBreakerPort;
  readonly providerSlug: string;
  readonly credentialId: string;
  readonly modelId: string;
}): typeof fetch {
  const wrapped = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ): Promise<Response> => {
    const response = await params.baseFetch(input, { ...init, redirect: "error" });
    const snapshot = parseRateLimitHeaders((name) =>
      response.headers.get(name)
    );
    const decision = evaluateProactiveThrottle(snapshot);

    if (decision.shouldCooldown) {
      await Promise.all([
        params.circuitBreaker.setCooldown({
          credentialId: params.credentialId,
          modelId: params.modelId,
          ttlSeconds: decision.ttlSeconds,
          reason: decision.reason,
        }),
        params.circuitBreaker.recordTelemetry(
          params.providerSlug,
          params.modelId,
          "proactiveCooldowns"
        ),
      ]).catch(() => {
        // Proactive cooldown updates must never break a successful LLM response
      });
    }

    return response;
  };

  return wrapped as typeof fetch;
}

export class DynamicLlmProviderFactory {
  private readonly circuitBreaker: CircuitBreakerPort;
  private readonly baseFetch: typeof fetch;
  private readonly openRouterReferer: string;
  private readonly openRouterTitle: string;
  private readonly cacheTtlMs: number;

  private readonly modelCache = new Map<
    string,
    { model: LanguageModel; expiresAtMs: number; apiKey: string }
  >();

  constructor(config: ProviderFactoryConfig) {
    this.circuitBreaker = config.circuitBreaker;
    this.baseFetch = config.baseFetch ?? globalThis.fetch;
    this.openRouterReferer =
      config.openRouterReferer ??
      process.env.NEXT_PUBLIC_SITE_URL?.trim() ??
      "https://folio.renult.xyz";
    this.openRouterTitle = config.openRouterTitle ?? "Folio AI Workspace";
    this.cacheTtlMs = config.cacheTtlMs ?? PROVIDER_CACHE_TTL_MS;
  }

  createLanguageModel(params: {
    provider: AiProviderEntity;
    model: AiModelEntity;
    credential: AiCredentialEntity;
    apiKey: string;
  }): LanguageModel {
    const url = new URL(params.provider.baseUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new Error("Provider URLs must use HTTPS and omit credentials, query strings and fragments.");
    }
    const cacheKey = `${params.provider.id}:${params.provider.adapterType}:${url.href}:${params.credential.id}:${params.model.modelId}`;
    const now = Date.now();
    const cached = this.modelCache.get(cacheKey);
    if (cached && cached.expiresAtMs > now && cached.apiKey === params.apiKey) {
      return cached.model;
    }

    const customFetch = createRateLimitAwareFetch({
      baseFetch: this.baseFetch,
      circuitBreaker: this.circuitBreaker,
      providerSlug: params.provider.slug,
      credentialId: params.credential.id,
      modelId: params.model.modelId,
    });

    let languageModel: LanguageModel;

    switch (params.provider.adapterType) {
      case "groq": {
        const groq = createGroq({
          apiKey: params.apiKey,
          baseURL: params.provider.baseUrl,
          fetch: customFetch,
        });
        languageModel = groq(params.model.modelId);
        break;
      }

      case "google": {
        const google = createGoogleGenerativeAI({
          apiKey: params.apiKey,
          baseURL: params.provider.baseUrl,
          fetch: customFetch,
        });
        languageModel = google(params.model.modelId);
        break;
      }

      case "openai_compatible": {
        const extraHeaders: Record<string, string> = {};
        if (
          params.provider.slug === "openrouter" ||
          params.provider.baseUrl.includes("openrouter.ai")
        ) {
          extraHeaders["HTTP-Referer"] = this.openRouterReferer;
          extraHeaders["X-Title"] = this.openRouterTitle;
        }
        const openaiCompatible = createOpenAICompatible({
          name: params.provider.slug,
          apiKey: params.apiKey,
          baseURL: params.provider.baseUrl,
          headers:
            Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined,
          fetch: customFetch,
        });
        languageModel = openaiCompatible.chatModel(params.model.modelId);
        break;
      }
    }

    for (const [key, entry] of this.modelCache) {
      if (entry.expiresAtMs <= now) this.modelCache.delete(key);
    }
    this.modelCache.set(cacheKey, {
      apiKey: params.apiKey,
      model: languageModel,
      expiresAtMs: now + this.cacheTtlMs,
    });

    return languageModel;
  }

  bustCache(): void {
    this.modelCache.clear();
  }
}
