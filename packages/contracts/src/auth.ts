import { z } from "zod";

export const AGENT_JWT_ISSUER = "workspace-web" as const;
export const AGENT_JWT_AUDIENCE = "workspace-agent" as const;
export const AGENT_JWT_TTL_SECONDS = 60 as const;

export const AgentRoleSchema = z.enum(["user", "admin"]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const AgentJwtClaimsSchema = z.object({
  sub: z.string().min(1),
  role: AgentRoleSchema,
  timezone: z.string().min(1).max(100),
  jti: z.string().min(1),
  iss: z.literal(AGENT_JWT_ISSUER),
  aud: z.literal(AGENT_JWT_AUDIENCE),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
});

export type AgentJwtClaims = z.infer<typeof AgentJwtClaimsSchema>;

export const AgentTokenResponseSchema = z.object({
  token: z.string().min(1),
  expiresAtMs: z.number().int().positive(),
});

export type AgentTokenResponse = z.infer<typeof AgentTokenResponseSchema>;
