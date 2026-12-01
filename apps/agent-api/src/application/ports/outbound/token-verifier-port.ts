import type { VerifiedAgentUser } from "../../../domain/entities/verified-user";

export interface TokenVerifierPort {
  verifyBearerToken(token: string): Promise<VerifiedAgentUser>;
}
