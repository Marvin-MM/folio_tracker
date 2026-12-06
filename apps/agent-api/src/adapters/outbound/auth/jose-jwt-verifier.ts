import { importSPKI, jwtVerify } from "jose";
import { isAdminEmail } from "@repo/core/policies/admin-policy";
import {
  AGENT_JWT_AUDIENCE,
  AGENT_JWT_ISSUER,
  AGENT_JWT_TTL_SECONDS,
  AgentJwtClaimsSchema,
} from "@repo/contracts";
import type { TokenVerifierPort } from "../../../application/ports/outbound/token-verifier-port";
import {
  createVerifiedAgentUser,
  type VerifiedAgentUser,
} from "../../../domain/entities/verified-user";
import { AgentAuthError, AgentDomainError } from "../../../domain/errors/agent-errors";

export interface JoseJwtVerifierConfig {
  readonly secret?: string;
  readonly publicKeyPem?: string;
  readonly resolveAccount?: (userId: string) => Promise<{
    role: VerifiedAgentUser["role"];
    timezone: string;
    assistantAutoApply?: boolean;
    isSuspended: boolean;
  } | null>;
}

const MIN_HS256_SECRET_LENGTH = 32;

export function resolveAgentAccountRole(account: { role: string; email: string; emailVerified: boolean }, adminEmails?: string): VerifiedAgentUser["role"] {
  return account.role === "admin" && account.emailVerified && isAdminEmail(account.email, adminEmails) ? "admin" : "user";
}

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

    const { algorithms, key } = await this.resolveVerifyKey();
    const { payload } = await jwtVerify(trimmed, key, {
      algorithms,
      issuer: AGENT_JWT_ISSUER,
      audience: AGENT_JWT_AUDIENCE,
      clockTolerance: 5,
      maxTokenAge: AGENT_JWT_TTL_SECONDS,
    }).catch(() => { throw new AgentAuthError(); });
    const parsed = AgentJwtClaimsSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AgentAuthError("Malformed agent JWT claims.");
    }

    const account = await this.config.resolveAccount?.(parsed.data.sub).catch(() => {
      throw new AgentDomainError("ACCOUNT_LOOKUP_UNAVAILABLE", "Account authorization is temporarily unavailable.", 503);
    });
    if (this.config.resolveAccount && (!account || account.isSuspended)) {
      throw new AgentAuthError("This account cannot use the agent.");
    }

    return createVerifiedAgentUser({
      userId: parsed.data.sub,
      role: account?.role === "user" ? "user" : parsed.data.role,
      timezone: account?.timezone ?? parsed.data.timezone,
      assistantAutoApply: account?.assistantAutoApply,
      jti: parsed.data.jti,
      expiresAtMs: parsed.data.exp * 1000,
    });
  }
}
