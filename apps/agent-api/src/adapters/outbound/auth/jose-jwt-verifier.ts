import { importSPKI, jwtVerify } from "jose";
import {
  AGENT_JWT_AUDIENCE,
  AGENT_JWT_ISSUER,
  AgentJwtClaimsSchema,
} from "@repo/contracts";
import type { TokenVerifierPort } from "../../../application/ports/outbound/token-verifier-port";
import {
  createVerifiedAgentUser,
  type VerifiedAgentUser,
} from "../../../domain/entities/verified-user";
import { AgentAuthError } from "../../../domain/errors/agent-errors";

export interface JoseJwtVerifierConfig {
  readonly secret?: string;
  readonly publicKeyPem?: string;
}

const MIN_HS256_SECRET_LENGTH = 32;

export class JoseJwtVerifier implements TokenVerifierPort {
  private cachedPublicKey: Promise<CryptoKey> | null = null;

  constructor(private readonly config: JoseJwtVerifierConfig = {}) {}

  private async resolveVerifyKey(): Promise<{
    algorithms: ("EdDSA" | "HS256")[];
    key: Uint8Array | CryptoKey;
  }> {
    const publicKeyPem = (
      this.config.publicKeyPem ?? process.env.AGENT_JWT_PUBLIC_KEY
    )?.trim();

    if (publicKeyPem) {
      if (!this.cachedPublicKey) {
        const normalizedPem = publicKeyPem.replace(/\\n/g, "\n");
        this.cachedPublicKey = importSPKI(normalizedPem, "EdDSA");
      }
      const key = await this.cachedPublicKey;
      return { algorithms: ["EdDSA"], key };
    }

    const secret = (this.config.secret ?? process.env.AGENT_JWT_SECRET)?.trim();
    if (!secret || secret.length < MIN_HS256_SECRET_LENGTH) {
      throw new AgentAuthError("Agent JWT verifier is not configured.");
    }

    return {
      algorithms: ["HS256"],
      key: new TextEncoder().encode(secret),
    };
  }

  async verifyBearerToken(token: string): Promise<VerifiedAgentUser> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new AgentAuthError("Missing bearer token.");
    }

    try {
      const { algorithms, key } = await this.resolveVerifyKey();
      const { payload } = await jwtVerify(trimmed, key, {
        algorithms,
        issuer: AGENT_JWT_ISSUER,
        audience: AGENT_JWT_AUDIENCE,
        clockTolerance: 5,
      });

      const parsed = AgentJwtClaimsSchema.safeParse(payload);
      if (!parsed.success) {
        throw new AgentAuthError("Malformed agent JWT claims.");
      }

      return createVerifiedAgentUser({
        userId: parsed.data.sub,
        role: parsed.data.role,
        timezone: parsed.data.timezone,
        jti: parsed.data.jti,
        expiresAtMs: parsed.data.exp * 1000,
      });
    } catch (error) {
      if (error instanceof AgentAuthError) {
        throw error;
      }
      throw new AgentAuthError("Invalid or expired agent authentication token.");
    }
  }
}
