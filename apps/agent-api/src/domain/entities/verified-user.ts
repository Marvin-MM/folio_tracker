export type AgentUserRole = "user" | "admin";

export interface VerifiedAgentUser {
  readonly userId: string;
  readonly role: AgentUserRole;
  readonly timezone: string;
  readonly assistantAutoApply?: boolean;
  readonly jti: string;
  readonly expiresAtMs: number;
}

export function createVerifiedAgentUser(
  input: VerifiedAgentUser
): VerifiedAgentUser {
  return Object.freeze({
    userId: input.userId,
    role: input.role,
    timezone: input.timezone,
    ...(input.assistantAutoApply !== undefined ? { assistantAutoApply: input.assistantAutoApply } : {}),
    jti: input.jti,
    expiresAtMs: input.expiresAtMs,
  });
}
