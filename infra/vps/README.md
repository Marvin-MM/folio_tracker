# Folio AI Agent — VPS Deployment & Vercel Cutover Guide

For a VPS already running k3s and Nginx, follow the [Vercel and k3s guide](../k3s/README.md).

This directory packages the production VPS runtime (`apps/agent-api`, private `SearXNG`, and unbuffered `Caddy` TLS reverse proxy) paired with the Vercel-hosted Next.js web application (`apps/web`).

---

## 1. Prerequisites

- **VPS:** Ubuntu 24.04 / Debian 12 with Docker Engine (`>= 26`) and Docker Compose v2, ports `80` and `443` open.
- **DNS:** Point an `A` / `AAAA` record for your agent runtime domain (e.g. `agent.folio.renult.xyz`) to your VPS IP.
- **Shared Services:**
  - Production **Turso** database (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) migrated through `0018_operation_draft_status.sql`.
  - Production **Upstash Redis** (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) for distributed circuit breakers, rate limits, and per-user daily AI quotas.

---

## 2. Generate Shared Secrets

Generate strong independent secrets (never reuse secrets across roles):

```bash
# 32-byte AES-256-GCM master key (MUST match on Vercel and VPS)
openssl rand -hex 32   # -> AI_SECRETS_ENCRYPTION_KEY

# Short-lived Better Auth -> VPS JWT signing secret (or Ed25519 keypair)
openssl rand -base64 32 # -> AGENT_JWT_SECRET

# Internal server-to-server secret for /v1/internal/index & /v1/internal/cache-bust
openssl rand -hex 32    # -> AGENT_INTERNAL_SECRET

# Internal SearXNG session secret
openssl rand -hex 32    # -> SEARXNG_SECRET
```

---

## 3. Configure & Launch the VPS Stack

Copy [the VPS template](.env.vps.example) to `infra/vps/.env.vps` and set permissions to `600`. Docker Compose builds from the full monorepo so the image can include workspace packages.

```env
AGENT_API_DOMAIN=agent.folio.renult.xyz
CADDY_ACME_EMAIL=ops@folio.renult.xyz
ADMIN_EMAILS=verified-admin@example.com

TURSO_DATABASE_URL=libsql://your-db-org.turso.io
TURSO_AUTH_TOKEN=your-turso-auth-token

UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
UPSTASH_REDIS_REST_TOKEN=your-upstash-token

AGENT_JWT_SECRET=your-generated-jwt-secret
AGENT_INTERNAL_SECRET=your-generated-internal-secret
AI_SECRETS_ENCRYPTION_KEY=your-64-hex-char-aes-key

WEB_APP_ORIGIN=https://folio.renult.xyz
NEXT_PUBLIC_SITE_URL=https://folio.renult.xyz
AGENT_WARMUP_EMBEDDINGS=1

SEARXNG_SECRET=your-generated-searxng-secret
```

Start the stack from `infra/vps/`:

```bash
cd infra/vps
docker compose --env-file .env.vps up -d --build
docker compose logs -f agent-api caddy
```

### Verify VPS Health & Isolation

```bash
# 1. Public HTTPS health check through Caddy
curl -fsS https://agent.folio.renult.xyz/health | jq .

# 2. Confirm unauthenticated access fails closed (401)
curl -i https://agent.folio.renult.xyz/v1/auth/me

# 3. Confirm SearXNG is NOT published on the host
ss -tulpn | grep 8080 || echo "OK: SearXNG is strictly internal"

# 4. Confirm internal SearXNG JSON works from inside agent-api
docker compose exec agent-api bun -e '
  const r = await fetch("http://searxng:8080/search?q=bun+runtime&format=json");
  console.log("SearXNG status:", r.status, "results:", (await r.json()).results?.length);
'
```

---

## 4. Database Migration & Default AI Seeding

Run once against your production Turso database (safe and idempotent):

```bash
TURSO_DATABASE_URL="libsql://..." TURSO_AUTH_TOKEN="..." bun run db:migrate
TURSO_DATABASE_URL="libsql://..." TURSO_AUTH_TOKEN="..." bun run db:seed-ai
```

Alternatively, sign in as an admin at `/app/admin/ai` and click **Seed Defaults**. To import provider keys from the server environment, use **Import Env Keys** or `bun run db:seed-ai-env` from the repo root. Both paths write encrypted credential slots. Configure the same verified `ADMIN_EMAILS` allowlist for the web app and VPS.

---

## 5. Vercel Monorepo Cutover (`apps/web`)

The web workspace includes [Vercel project settings](../../apps/web/vercel.json).

1. Open your Vercel Project → **Settings → General → Root Directory**:
   - Set **Root Directory** to `apps/web`.
   - Enable **"Include files outside the root directory in the Build Step"** (required for Bun workspaces `@repo/db`, `@repo/core`, `@repo/contracts`).
2. **Build & Development Settings (managed directly via Vercel Dashboard Git integration):**
   - Install Command: `bun install --frozen-lockfile` (picked up from `apps/web/vercel.json`).
   - Build Command: `bun run build` (picked up from `apps/web/vercel.json`).
   - Output Directory: Framework default (`.next`).
   - Keep database migrations out of Vercel’s build command (`bun run db:migrate` runs from GitHub Actions or manually before rollout).
3. **Environment Variables (Production & Preview):**
   - `NEXT_PUBLIC_AGENT_API_URL=https://agent.folio.renult.xyz` *(must be present at build time so `apps/web/next.config.ts` adds the VPS origin to the CSP `connect-src` header)*.
   - `AGENT_API_INTERNAL_URL=https://agent.folio.renult.xyz`
   - `AGENT_JWT_SECRET` *(exact match with VPS, or `AGENT_JWT_PRIVATE_KEY` paired with VPS `AGENT_JWT_PUBLIC_KEY`)*.
   - `AGENT_INTERNAL_SECRET` *(exact match with VPS)*.
   - `AI_SECRETS_ENCRYPTION_KEY` *(exact match with VPS)*.
   - Preserve existing `TURSO_*`, `BETTER_AUTH_*`, `UPSTASH_REDIS_*`, `INNGEST_*`, `RESEND_*`, `VAPID_*`, and `ADMIN_EMAILS` variables.
4. Trigger a clean production deploy and verify:
   - `/app/admin/ai` loads for admins (and returns `404` for standard users).
   - Add at least one encrypted provider credential (e.g., Groq free key) and click **Probe Model** to verify end-to-end live HTTP 200, JSON, and `ui_act` tool-calling compliance.
