export class AgentDomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class AgentAuthError extends AgentDomainError {
  constructor(message = "Invalid or expired agent authentication token.") {
    super("UNAUTHORIZED", message, 401);
  }
}

export class AdminForbiddenError extends AgentDomainError {
  constructor(message = "Administrator privileges are required.") {
    super("FORBIDDEN", message, 403);
  }
}

export class InternalAuthError extends AgentDomainError {
  constructor(
    message = "Invalid or missing internal service secret.",
    statusCode = 401
  ) {
    super("INTERNAL_UNAUTHORIZED", message, statusCode);
  }
}

export class AgentValidationError extends AgentDomainError {
  constructor(message: string) {
    super("VALIDATION_ERROR", message, 400);
  }
}

export class AgentNotFoundError extends AgentDomainError {
  constructor(message = "Requested resource was not found.") {
    super("NOT_FOUND", message, 404);
  }
}

export class AgentForbiddenError extends AgentDomainError {
  constructor(message = "You do not have permission to access this resource.") {
    super("FORBIDDEN", message, 403);
  }
}

export class AgentConflictError extends AgentDomainError {
  constructor(message: string) {
    super("CONFLICT", message, 409);
  }
}

export class EmbeddingDimensionError extends AgentDomainError {
  constructor(expected: number, actual: number) {
    super(
      "EMBEDDING_DIMENSION_MISMATCH",
      `Expected ${expected}-dimensional embedding vector, received ${actual}.`,
      500
    );
  }
}

export class QuotaExceededError extends AgentDomainError {
  readonly resetAtMs: number;
  readonly limit: number;
  readonly used: number;
  readonly bucket: string;

  constructor(params: {
    bucket: string;
    limit: number;
    used: number;
    resetAtMs: number;
    message?: string;
  }) {
    super(
      "QUOTA_EXCEEDED",
      params.message ??
        `Daily AI quota exceeded (${params.used}/${params.limit} for ${params.bucket}).`,
      429,
      {
        bucket: params.bucket,
        limit: params.limit,
        used: params.used,
        resetAtMs: params.resetAtMs,
      }
    );
    this.bucket = params.bucket;
    this.limit = params.limit;
    this.used = params.used;
    this.resetAtMs = params.resetAtMs;
  }
}

export class NoHealthyModelError extends AgentDomainError {
  constructor(
    message = "No healthy AI model candidates are currently available for this request."
  ) {
    super("NO_HEALTHY_MODEL", message, 503);
  }
}

export class SsrfBlockedError extends AgentDomainError {
  readonly blockedUrl: string;

  constructor(blockedUrl: string, reason: string) {
    super("SSRF_BLOCKED", `Blocked unsafe research URL: ${reason}`, 403, {
      reason,
    });
    this.blockedUrl = blockedUrl;
  }
}

export class PromptInjectionQuarantinedError extends AgentDomainError {
  constructor(sourceLabel: string, reason: string) {
    super(
      "PROMPT_INJECTION_QUARANTINED",
      `Untrusted content from ${sourceLabel} was quarantined: ${reason}`,
      422,
      { sourceLabel, reason }
    );
  }
}
