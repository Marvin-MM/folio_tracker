import { importPKCS8, SignJWT } from "jose";
import { ulid } from "ulidx";
import {
  AGENT_JWT_AUDIENCE,
  AGENT_JWT_ISSUER,
  AGENT_JWT_TTL_SECONDS,
  AgentJwtClaimsSchema,
  type AgentRole,
  type AgentTokenResponse,
} from "@repo/contracts";

export class AgentJwtConfigError extends Error {
  readonly code = "AGENT_JWT_NOT_CONFIGURED";

  constructor(
    message = "Agent JWT signing secret or private key is not configured."
  ) {
    super(message);
    this.name = "AgentJwtConfigError";
  }
}

export interface SignAgentJwtInput {
  userId: string;
  role: AgentRole;
  timezone: string;
}

export interface AgentJwtSignConfig {
  secret?: string;
  privateKeyPem?: string;
  nowMs?: () => number;
  ttlSeconds?: number;
}

const MIN_HS256_SECRET_LENGTH = 32;

async function resolveSigningKey(config: AgentJwtSignConfig): Promise<{
  alg: "EdDSA" | "HS256";
  key: Uint8Array | CryptoKey;
}> {
  const privateKeyPem = (
    config.privateKeyPem ?? process.env.AGENT_JWT_PRIVATE_KEY
  )?.trim();

  if (privateKeyPem) {
    const normalizedPem = privateKeyPem.replace(/\\n/g, "\n");
    const key = await importPKCS8(normalizedPem, "EdDSA");
    return { alg: "EdDSA", key };
  }

  const secret = (config.secret ?? process.env.AGENT_JWT_SECRET)?.trim();
  if (!secret || secret.length < MIN_HS256_SECRET_LENGTH) {
    throw new AgentJwtConfigError(
      "AGENT_JWT_SECRET must be at least 32 characters (or configure AGENT_JWT_PRIVATE_KEY)."
    );
  }

  return { alg: "HS256", key: new TextEncoder().encode(secret) };
}

export async function signAgentJwt(
  input: SignAgentJwtInput,
  config: AgentJwtSignConfig = {}
): Promise<AgentTokenResponse> {
  const { alg, key } = await resolveSigningKey(config);
  const nowMs = (config.nowMs ?? (() => Date.now()))();
  const ttlSeconds = config.ttlSeconds ?? AGENT_JWT_TTL_SECONDS;
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const jti = ulid();

  const claims = AgentJwtClaimsSchema.parse({
    sub: input.userId,
    role: input.role,
    timezone: input.timezone.trim() || "UTC",
    jti,
    iss: AGENT_JWT_ISSUER,
    aud: AGENT_JWT_AUDIENCE,
    iat,
    exp,
  });

  const token = await new SignJWT({
    role: claims.role,
    timezone: claims.timezone,
  })
    .setProtectedHeader({ alg, typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer(claims.iss)
    .setAudience(claims.aud)
    .setJti(claims.jti)
    .setIssuedAt(claims.iat)
    .setExpirationTime(claims.exp)
    .sign(key);

  return {
    token,
    expiresAtMs: exp * 1000,
  };
}
