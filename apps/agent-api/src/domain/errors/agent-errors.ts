export class AgentDomainError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class AgentAuthError extends AgentDomainError {
  constructor(message = "Invalid or expired agent authentication token.") {
    super("UNAUTHORIZED", message, 401);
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

export class EmbeddingDimensionError extends AgentDomainError {
  constructor(expected: number, actual: number) {
    super(
      "EMBEDDING_DIMENSION_MISMATCH",
      `Expected ${expected}-dimensional embedding vector, received ${actual}.`,
      500
    );
  }
}
