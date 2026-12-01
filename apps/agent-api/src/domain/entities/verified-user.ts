export type AgentUserRole = "user" | "admin";

export interface VerifiedAgentUser {
  readonly userId: string;
  readonly role: AgentUserRole;
  readonly timezone: string;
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
    jti: input.jti,
    expiresAtMs: input.expiresAtMs,
  });
}
