# Folio

**Folio** is a calm, high-density productivity workspace combining **Tasks**, **Markdown Notes**, **Natural-Language Quick Capture (`⌘K`)**, **Durable Multi-Channel Reminders**, **Shared Projects with RBAC**, **Real-Calendar Habit Tracking with Bidirectional Task Sync**, an **Accountability Circle** with configurable review windows, and **Universal Operations Blueprints & Guided Execution Runs**.

Designed around a tactile **Warm Paper (Light)** and **Carbon Ink (Dark)** aesthetic (`shadcn/ui` Mira), Folio keeps personal Inbox tasks, unlinked notes, and habits strictly private by default while allowing deliberate, auditable collaboration inside the app.

> Looking for the complete visual systems blueprint (ER schemas, request/auth isolation, outbox reconciliation, reminder state machine, Task ↔ Habit ACID sync, dynamic comment-window policy, and Vercel scale invariants)? Read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**. For the product review behind the monthly report, challenge-engine, and daily-use recommendations, see **[docs/PRODUCT-REVIEW.md](docs/PRODUCT-REVIEW.md)**.

---

## Key Capabilities

- **Panda AI Assistant:** Chat about tasks, notes, habits, projects, visual Recharts analytics, and Operation drafts with a live 3D Panda presence. Switch between **Review Mode** (selective approval cards) and **Auto Mode (Full Access)** with an explicit opt-in confirmation dialog, clean read-only executed receipts, 24-hour conflict-checked 1-click Undo, broken-turn Retry, and Private Draft isolation for agent-authored Operations.

- **Personal Productivity:** Inbox, Today, Upcoming, and Reminders smart views with optimistic mutations, fractional-index reordering (with automatic keyspace rebalancing), and a non-blocking `440px` desktop inspector.
- **Quiet & Timed Markdown Notes:** Lightweight markdown notes with tags, pinning, and instant search—quiet by default, with optional timed reminders attached atomically.
- **Natural-Language Quick Capture (`⌘K`):** Live inline date/time parsing anchored to your IANA timezone (`"Pay invoice tomorrow 9am"`, `"n: Renewal code next Friday 10am"`).
- **Durable Hybrid Reminders & PWA Push:** 14-day scheduling horizon, 5-minute Outbox Reconciliation, optimistic version locking, Service Worker push quick actions (`Snooze 15m`, `Mark Done`), automatic `404`/`410` endpoint pruning, and Resend email fallback.
- **Real-Calendar Habit Tracking, Metadata, Saved Views, Day Ledger & Timeout-Proof History Import:** Full 28–31 day monthly calendar matrix with optimistic cell cycling (`done` / `skipped` / `missed`), optional miss-reason quick-tagging (`tired`, `work`, `travel`, `forgot`, `sick`, `low_motivation`, `other`), habit metadata (`energyNeed`, `place`, `tags`) with 6 built-in + custom Saved Views (incl. `Low-energy day` toggle on Today), dedicated `/app/day/[date]` Day Ledger with lazy-written daily entries (`habit_day_entries`: energy, sleep hours, day note, rotating journal prompt), range-based excusing (`habit_excuse_ranges`), computed day/month/weekly rollups & highlights, elapsed-to-date scoring, mid-month `startDate` support, weekly-target habits, rest passes that protect streaks, per-month curated habit rosters (`habit_month_rosters`) with 1-click previous-month carry-over & editing, strict future-month lock (months unlock when they begin), deterministic month locking (`habit_month_locks`) with configurable grace window (default 3 days, manual lock on month-end or during grace, automatic view-only lock after grace, optional scrypt-hashed 4–6 digit Accountability PIN with 5-attempt lockout & 30-minute timed temporary unlock), 2-phase chunked multi-year history import (`POST /api/workspace/habits/import-history`, `.xlsx`/`.csv`/`.txt` up to 50,000 marks streamed in 1,500-mark Turso `db.batch()` chunks with live progress & idempotent retry), monochrome Recharts trend visualizations, bidirectional ACID Task ↔ Habit sync, and 15-minute timezone-aware habit nudges.
- **Accountability Circle & Dynamic Review Windows:** Invite accountability monitors via Quick-Pick collaborators or anti-enumeration email/token links (`/invite/habit/[token]`), share all or strictly selected habits (zero-leak DAL projection), enforce global or per-monitor commenting cadences (`weekly_window`, `interval_days`, or `anytime`) evaluated in the owner's IANA timezone, exchange threaded cycle reviews and monochrome reactions (`ack`, `solid`, `push`), and send automated hourly review-open digests.
- **Universal Operations Blueprints, Collaboration, Public Explore & Guided Runner (`/app/operations`, `/explore`, `/ops/[slug]`, `/u/[handle]` — Phases 1 & 2):** Domain-adaptive playbooks supporting `general`, `tech`, `cooking`, `fitness`, `diy`, `business`, and `study` with immutable version snapshots (`operation_versions`), atomic optimistic concurrency locking (`editVersion`), audit-preserving rollback, pre-publish secret scanning (`secret-scanner.ts` hard-blocking PEM keys, DB credentials, API tokens, and literal passwords + explicit warning-ack gate for advisories), 3-state visibility (`private` / `unlisted` with timing-safe SHA-256 `?token=` + rotation / `public`), **Next.js 16 native `'use cache'`** (`cacheComponents: true` + `cacheTag`/`updateTag`) powering the Public Explore Directory (`/explore`), Creator Profiles with Follows (`/u/[handle]`, editable `@handle` & `bio` in Settings), and logged-out **Guest Browser Runner** (`/ops/[slug]`), strict direct-Turso Private RBAC (`owner` / `collaborator` / `viewer` + opt-in `share_with_project` Project Team inheritance + `404` private isolation), 3-tab Share Modal with anti-enumeration Smart Dual Invites (`/invite/operation/[token]`), attributed Forking (`forkedFromId` with `ON DELETE SET NULL` + atomic `forkCount`), live Step Flagging & Resolution, daily Inngest Staleness Review Audits, single-pass non-recursive `{{variable}}` interpolation, RAM-only `secret` variables, XSS-safe GFM Markdown (`SafeMarkdown`), interactive countdown step timers (`StepTimer`), offline-resilient execution cache + automatic reconnect sync, Task/Reminder scheduling, and atomic run completion → linked Habit auto-logging.
- **Shared Projects, RBAC & Unified Activity Timelines:** Direct-Turso `owner` / `editor` / `viewer` authorization (viewers remain read-only on shared items while still attaching private personal reminders), single-use 7-day invitation links stored as SHA-256 hashes, with email delivery and an in-app notification plus eligible Web Push for verified existing recipients, and a unified Warm Paper / Carbon Ink day-grouped chronological `<ActivityTimeline />` across Project Activity (with category filters and click-to-inspect Detail Sheet links), Reminders (`Recently triggered`), Accountability Circle cycle reviews, and the Notification Bell popover.
- **Env-Synced Admin Operations Portal (`/app/admin`):** Configure comma-separated `ADMIN_EMAILS` in your environment to automatically promote matching verified accounts at boot (`apps/web/src/instrumentation.ts`), on sign-up/update, and at runtime — and reconcile removed administrators at startup and on admin access (fail-closed when empty). Includes instant streaming shell (`loading.tsx`), per-request `React.cache()` auth deduplication, Turso `db.batch()` KPIs + SQL `GROUP BY` 14-day analytics, lazy section-scoped Users & Activity Timeline tabs (`?section=overview|users|timeline`), timed parallel subsystem health probes (Turso/libSQL, Redis, Inngest v4, Auth & Admin Policy, Push/Email), safe session-revoke/suspension controls (blocking self/admin suspension), and an immutable `admin_audit_logs` timeline. Non-admins never see the link and receive HTTP `404` (`Not Found`) on `/app/admin` and `403` on `/api/admin/overview`.
- **Instant Cached Navigation & State Management:** Hybrid TanStack React Query v5 (user-scoped server cache with client-clock hydration, `keepPreviousData`, disambiguated habit roots, split stable/volatile shell contexts, and aligned 60s hover/focus prefetching across 13 authenticated `/api/workspace/*` read routes + Next.js 16 `cacheComponents: true` / `partialPrefetching: true` `<Suspense>` streaming shells & `staleTimes`) and Zustand v5 (strictly non-PII UI layout preferences with cookie-backed zero-CLS rail width), with client-side Habits scoring toggles, single hoisted Popover `HabitsMatrix`, per-route code splits, `chrono-node/en`, lazy-loaded `DetailSheet` / `⌘K` Quick Capture / Recharts chunks, Service Worker `BroadcastChannel` sync, and full cache/offline-run/secret/session wipe on sign-out and account switch.
- **Public landing page and installable PWA.** The public home page introduces Folio through an interactive sample workspace, an interactive **Panda AI** playground (comparing Review Mode and Auto Mode live), a workflow tour, illustrated feature cards, and a link to public blueprints. It supports both themes and reduced motion. Folio includes `WebApplication` JSON-LD, dynamic Open Graph/Twitter cards, `robots.txt`/`sitemap.xml`, `noindex` guards on private routes, portrait and landscape iOS launch images, a self-contained installed launch screen at `/launch`, and an offline retry screen. The service worker caches the launch document and includes the offline screen in its installed scripts. Installed users follow discovery links into the authenticated workspace. Each workspace launch checks the current session and requests the current app.
- **Production Hardening:** Live session revocation and suspension checks on subsequent requests (`cookieCache` disabled), sliding-window per-IP + per-email rate limiting (`429` + `Retry-After` + `X-RateLimit-*`), strict anti-SSRF Web Push endpoint allowlist, strict anti-enumeration Smart Dual Invites, delivery-time zero-leak authorization re-checks, shared-device push & client-cache cleanup on sign-out, safe co-owned project reassignment on account offboarding, Migration `0010` FK & composite indexes, global error boundary, strict CSP/security headers, and `/api/health`.

---

## Core Stack

| Layer | Technology |
| :--- | :--- |
| **Framework & Language** | Next.js 16 (App Router, Turbopack), React 19, TypeScript (`strict`), Bun, Turborepo |
| **Assistant Runtime** | Bun, Elysia, AI SDK 7, local ONNX embeddings, SearXNG research |
| **Deployment** | Vercel for web, Docker Hub and k3s for the agent behind Nginx |
| **Client State & Caching** | TanStack React Query v5 (server state), Zustand v5 (non-PII UI prefs), Next.js `staleTimes` |
| **UI & Visualization** | Tailwind CSS v4, `shadcn/ui` (Mira preset), `@ui-sdk/react`, Recharts (lazy-loaded) |
| **Database & ORM** | Turso / libSQL (SQLite locally), Drizzle ORM |
| **Authentication** | Better Auth (Google OAuth in production; Email/Password + Google OAuth in local dev) |
| **Durable Workflows** | Inngest v4 (reminders, outbox reconciliation, habit nudges, review digests, async emails) |
| **Rate Limiting** | Upstash Redis (production), Local Redis or In-Memory (dev/test) |
| **Notification Delivery** | Web Push (VAPID) + PWA Service Worker, Resend |

---

## Architecture at a Glance

```mermaid
flowchart LR
  Browser["Browser / PWA\n(Warm Paper · Carbon Ink)"] --> Edge["Next.js 16 Edge & Proxy\nCSP · cacheComponents ('use cache') · private, no-store on /app, /api, /invite & ?token="]
  Edge --> Core["Server Actions · RSC · API\nZod -> requireSession -> Pure Domain & Services"]
  Core --> Turso[("Turso / libSQL (51 tables)\nACID · Direct-Turso RBAC, Admin, Ops & Circle Scope\nCascading FKs · Versions · Runs · Social/Invites · Flags · Day Ledger & Views · Month Locks · Outbox")]
  Browser -->|Session-scoped JWT| Agent["Bun / Elysia agent API"]
  Agent --> Turso
  Agent --> Models["Configured model providers"]
  Core --> Redis[("Upstash / Local Redis\nRateLimiter")]
  Core -->|"Post-commit deterministic events"| Inngest["Inngest v4 (17 Functions)\nReminders · Nudges · Review Digests · Ops Staleness & Invites\nconcurrency: 5 (env-configurable) · LIMIT 200"]
  Inngest --> Channels["In-App · Web Push · Resend"]
```

For full visual flowcharts, the workspace and assistant ER model, Operations Blueprints, Collaboration RBAC & Public Explore caching, env-synced admin role enforcement, per-month habit rosters, saved views, `/app/day/[date]` Day Ledger & dynamic month locking, timeout-proof chunked imports, reminder state machine, Task ↔ Habit sync, Accountability Circle invite/policy flows, and production invariants, see **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Getting Started (Local Development)

Folio boots locally with **zero external cloud accounts required**—local SQLite (`file:local.db`), in-memory rate limiting, and redacted auth/invitation email logs work out of the box. Reminder emails require a configured provider.

### Prerequisites

- **Node.js 22.16 or newer on 22.x, Node 24.x, or Node 26+**
- **Bun 1.4.5** for workspaces and Turborepo

### 1. Clone & Install

```bash
git clone <your-repo-url> folio
cd folio
bun install --frozen-lockfile
```

### 2. Configure Environment

```bash
cp .env.example .env.local
```

Generate a local `BETTER_AUTH_SECRET` (at least 32 random bytes) and paste it into `.env.local`:

```bash
openssl rand -base64 32
```

Minimal `.env.local` to start immediately:

```env
TURSO_DATABASE_URL="file:local.db"
BETTER_AUTH_SECRET="<paste-generated-secret>"
BETTER_AUTH_URL="http://localhost:3000"
INNGEST_DEV="1"
```

*(Optional)* To test PWA Web Push notifications locally, generate a local VAPID keypair and add it to `.env.local`:

```bash
bunx web-push generate-vapid-keys
```

### 3. Apply Database Migrations

```bash
bun run db:migrate
```

### 4. Optional assistant setup

`apps/web` and `apps/agent-api` resolve the same root `file:local.db`. Set a local agent signing secret, an internal service secret, and a 32-byte hex vault key in `.env.local`. Set `ADMIN_EMAILS` to the verified email you use for the QA admin. Run `bun run db:seed-ai` for the provider registry and `bun run db:seed-ai-env` to import any configured provider keys into encrypted credential slots. An admin can also run those operations under **AI Control Plane**. The workspace is usable without provider keys.

### 5. Start the App

```bash
# Terminal 1 — Next.js web app and Bun agent API
bun run dev

# Terminal 2 — Local reminder delivery, nudges and review digests
bun run dev:inngest
```

Open `http://localhost:3000` (health check: `http://localhost:3000/api/health`, local Inngest dashboard: `http://localhost:8288`).

For a different web port, pass that web server's `/api/inngest` URL to `inngest-cli dev -u`. If you also change the Inngest port, set `INNGEST_BASE_URL` in both apps. Reminder changes are committed while the Dev Server is unavailable, then the outbox reconciler delivers eligible reminders after it reconnects.

Stopping the production web server with Ctrl+C can report exit code 130. When switching to `bun dev`, the first request includes development compilation. An expired workspace session redirects to sign-in and preserves the requested page. A connect timeout to `oauth2.googleapis.com:443` during sign-in means the server could not reach Google's token endpoint. Check DNS, outbound HTTPS and any required proxy from the machine running Next.js, then start a fresh sign-in.

---

## Environment Variables

All variables are documented in [`.env.example`](.env.example).

| Variable | Scope | Purpose |
| :--- | :--- | :--- |
| `TURSO_DATABASE_URL` | Required | `file:local.db` locally, or `libsql://<db>-<org>.turso.io` in production |
| `FOLIO_SQLITE_SYNCHRONOUS` | Local SQLite | WAL uses `NORMAL` by default. An OS crash or power loss can lose recent acknowledged commits. Choose `FULL` to sync the WAL on each commit. |
| `TURSO_AUTH_TOKEN` | Production | Turso database auth token |
| `TURSO_SYNC_URL` | Legacy file-plus-sync configuration | App and migration connections now use this remote primary directly so revocations are visible on the next request. Prefer setting `TURSO_DATABASE_URL` to the primary URL. A standalone SQLite VPS uses only the file URL. |
| `NOTIFICATION_OUTBOX_SECRET` | Optional | Stable secret shared by the app and its workers for encrypted pending invitation and activity events. Defaults to `BETTER_AUTH_SECRET`. Drain the queue before rotating the active key. |
| `BETTER_AUTH_SECRET` | Required | Session signing secret (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL` | Required | Canonical app URL (`http://localhost:3000` or `https://<domain>`) |
| `NEXT_PUBLIC_SITE_URL` | Optional | Public canonical origin override for SEO metadata, sitemap, and Open Graph URLs (falls back to `BETTER_AUTH_URL` or `https://folio.renult.xyz`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Production (optional locally) | Powers Google OAuth sign-in (sole sign-in method in production; local dev supports both Google and Email/Password) |
| `ADMIN_EMAILS` | Optional | Comma-separated allowlist of verified user emails automatically promoted to `admin` at boot/runtime and automatically demoted when removed (fail-closed when unset) |
| `RESEND_API_KEY` / `EMAIL_FROM` | Email delivery | The key authorizes sending. `EMAIL_FROM` supplies the full sender, such as `Folio <folio@example.com>`. With no key, reminders skip email and invitation and auth flows use redacted logs. |
| `INNGEST_DEV` | Local Dev | Set `"1"` locally; omit in production |
| `INNGEST_BASE_URL` | Optional | Custom Inngest endpoint. By default, local development uses `http://localhost:8288`. |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | Production | Inngest Cloud authentication |
| `INNGEST_CONCURRENCY_LIMIT` | Optional | Per-function worker concurrency cap (defaults to `5` for Inngest Free Plan) |
| `REDIS_URL` | Local Dev | Optional local Redis (e.g. `redis://127.0.0.1:6379`); falls back to memory |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Production | Serverless Upstash Redis for rate limiting |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push | The key pair identifies the app to push services. The subject is the operator’s monitored `mailto:` address or public HTTPS contact URL. |
| `NEXT_PUBLIC_AGENT_API_URL` / `AGENT_API_INTERNAL_URL` | Assistant | Browser and server URLs for the agent API. The public URL is consumed by the production CSP at build time. |
| `AGENT_JWT_SECRET` or `AGENT_JWT_PRIVATE_KEY` / `AGENT_JWT_PUBLIC_KEY` | Assistant | Sign and verify scoped agent JWTs. Use the same development secret, or give the web app the Ed25519 private key and the agent API its public key. |
| `AGENT_INTERNAL_SECRET` / `AI_SECRETS_ENCRYPTION_KEY` | Assistant | Authenticate server-to-server requests and encrypt provider credentials. Configure matching values on the web app and agent API. |
| `WEB_APP_ORIGIN` / `AGENT_API_PORT` | Agent API | Allowed web origin and runtime listener port. |
| `SEARXNG_BASE_URL`, `EMBEDDING_CACHE_DIR`, `AGENT_WARMUP_EMBEDDINGS` | Agent API | Optional private research endpoint and local embedding runtime settings. |
| `GROQ_API_KEY`, `NVIDIA_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | Optional server env | Import provider credentials into the encrypted registry. |

---

Local backups use the SQLite online backup API. Node 22 prints an experimental API notice. Back up the live database from a directory where SQLite can maintain its WAL sidecars. Keep an off-host copy and rehearse restoration. For recovery from an offline WAL set, stop writers and keep the main file and its matching `-wal` together. Restore can rebuild a missing `-shm` in a private temporary directory. It verifies the Folio migration history marker, SQLite integrity and foreign keys before replacing the destination.

## Scripts & Testing

```bash
bun run dev          # Start the web and agent API development tasks
bun run build        # Create optimized production build
bun run --cwd apps/web start  # Serve the production web build
bun run typecheck    # Check all workspaces, including generated Next.js route types
bun run lint         # Run ESLint
bun run test         # Run the unit and integration suites with disposable SQLite databases
bun run db:generate  # Generate Drizzle SQL migrations after schema changes
bun run db:migrate   # Apply Drizzle migrations to TURSO_DATABASE_URL
bun run db:seed-ai    # Seed the provider and model registry
bun run db:seed-ai-env # Import configured provider keys into encrypted vault slots
bun run db:backup    # Take a consistent online SQLite snapshot under .backups/
bun run db:restore <backup-file>  # Restore after stopping application writes
bun run db:studio    # Launch Drizzle Studio
```

`bun run test` executes completely offline against isolated temporary SQLite databases and verifies schema FK/XOR/partial-unique constraints, ACID rollbacks, cross-tenant IDOR protection, env-driven `ADMIN_EMAILS` promotion/demotion/audit-logging/self-suspension guardrails, revoked-access delivery blocking, concurrent double-accept/double-delivery races, outbox recovery, `404`/`410` push pruning, sliding-window HTTP `429` rate limiting, real-calendar habit analytics, bidirectional Task ↔ Habit sync, dynamic global/per-monitor comment windows, zero-leak selective-scope projections, anti-enumeration dual monitor invites, fractional rebalancing, and safe account offboarding.

---

## Contributor Push & PR Workflow

Folio uses **one focused branch and one PR per feature**. Never push directly to `main`.

1. **Start current:** `git switch main && git pull --ff-only && bun install --frozen-lockfile`.
2. **Branch per feature:** `git switch -c feat/<short-name>` (or `fix/`, `docs/`). Keep unrelated work out of the branch so review and rollback stay easy.
3. **Commit small and meaningful:** use conventional prefixes such as `feat(habits):`, `fix(reminders):`, `docs:`. Include generated Drizzle migrations/snapshots with the schema change that produced them, and never commit `.env.local` or local SQLite files.
4. **Verify before pushing:**
   ```bash
   bun run typecheck
   bun run lint
   bun run test
   bun run build
   ```
5. **Rebase, don't merge:** `git fetch origin && git rebase origin/<base-branch>`. If this is a stacked PR, base it on the previous feature branch and keep each PR's diff limited to its own feature.
6. **Push your own branch:** `git push -u origin <branch>`. After a rebase, use `git push --force-with-lease origin <branch>` only on your own branch—never on `main` or a collaborator's branch.
7. **Open the PR:** `gh pr create --base <base-branch> --head <branch> --title "..." --body "..."`. Explain *what*, *why*, *how it was tested*, and any migration/deployment notes. Add screenshots for UI changes.
8. **After review:** address feedback with new commits, re-run checks, then `git fetch origin && git rebase origin/<base-branch>` and `--force-with-lease` again. When a stacked base PR merges, retarget with `gh pr edit --base main`, rebase onto the new `origin/main`, and re-run checks.
9. **Merge cleanly:** prefer squash or rebase merge with a linear history; delete the merged branch afterward. Keep documentation for unmerged features inside their own PR branches rather than describing them as shipped on `main`.

---

## Project Layout

```text
apps/web/          Next.js workspace, auth, Server Actions, Inngest, and ui-sdk
apps/agent-api/    Elysia chat runtime, routing, research, proposals, and indexing
packages/core/    Shared authorized repositories, workspace services, and domain rules
packages/contracts/ Shared chat, tool, action and proposal contracts
packages/db/      Drizzle schema, connection setup, and migrations 0000–0018
infra/k3s/        Agent workloads, Nginx configuration, and production deployment guide
infra/vps/        Alternative single-host Compose deployment
```

---

## Production Deployment (Vercel + Turso + Inngest + Upstash + Resend)

Use the [Vercel and k3s deployment guide](infra/k3s/README.md) for project settings, production secrets, and the GitHub Actions release. Vercel’s dashboard Git integration deploys `apps/web` directly on pushes to `main`, while GitHub Actions runs CI checks, migrates the shared Turso database, and rolls out the immutable `apps/agent-api` image to k3s.

1. **Provision Turso:**
   ```bash
   turso db create folio-prod
   turso db show folio-prod --url
   turso db tokens create folio-prod

   ```
2. **Google OAuth (required for production sign-in):** Create a Web OAuth 2.0 Client in Google Cloud Console with callback `https://<your-domain>/api/auth/callback/google`.
3. **Web Push VAPID Keys:** Run `bunx web-push generate-vapid-keys` and configure `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT="mailto:notifications@<your-domain>"`.
4. Configure the sending identity and key using the Resend setup below.
5. **Upstash Redis:** Provision an Upstash Redis database and set `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` for distributed rate limiting.
6. **Deploy on Vercel & Sync Inngest Cloud:**
   - Set the Vercel Root Directory to `apps/web` and allow workspace files outside it.
   - Configure the production environment variables in the Vercel dashboard (Vercel deploys `apps/web` automatically on pushes to `main`, while GitHub Actions handles migrations and the k3s `agent-api` release).
   - The repository sets Vercel Functions to Mumbai (`bom1`) for the reported `aws-ap-south-1` primary. Confirm the primary location with `turso db show <db-name>` and verify the serving function region after deployment.
   - Connect the Inngest Vercel integration (or sync `https://<your-domain>/api/inngest` with `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY`).
7. **Post-Deploy Verification:**
   - `GET https://<your-domain>/api/health` → `200 { "status": "ok", "database": "connected" }` with `Cache-Control: private, no-store`.
   - `GET https://<your-domain>/sw.js` → `Cache-Control: no-cache, no-store, must-revalidate`.
   - Verify `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy` headers on responses.

### Verify the installed PWA after deployment

1. On the existing iPhone Home Screen icon, open Folio over Wi-Fi so the worker can update. Fully close the app, turn on Airplane Mode, and reopen it. Check that Retry appears. Restore Wi-Fi, tap Retry once, and verify the requested page opens. An icon created by an older release can retain its original inbox start URL and startup artwork.
2. To test the new iOS launch metadata on the iPhone 14 Pro, add Folio to the Home Screen again from Safari after deployment. Use a separate test installation if you rely on the existing one for offline work or push. Open the fresh icon in portrait and landscape, in light and dark appearances. Measure tap to the first Folio screen separately from tap to inbox or sign-in. Verify push enrollment for the new installation in notification settings. [Web app manifest updates](https://web.dev/learn/pwa/update)
3. In the installed app, open a shared blueprint and a creator profile. Both should open inside the workspace, with sign-in first when needed. Open the same share links in an ordinary signed-out browser to verify the public views. An invitation should still open its acceptance screen.

### Send from folio@example.com with Resend

Apply pending migrations through `0018_operation_draft_status` to the intended database before starting the updated apps and workers.

1. In Resend → Domains, add **`example.com`**. In the DNS zone for `example.com`, publish the exact sending records shown for that subdomain, including DKIM and the return-path SPF and MX records. A DNS provider that automatically appends `example.com` expects relative record names. Leave existing mailbox MX records in place. Wait for Resend to show **Verified**. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
2. Create a Resend API key with **Sending access** scoped to `example.com`. Set the two server-side values below in the environment that runs Folio and its notification workers. Restart locally or redeploy the relevant Vercel environment. In the Vercel dashboard, enter the sender value without surrounding quotes. [Resend API keys](https://resend.com/docs/dashboard/api-keys/introduction)

   ```dotenv
   RESEND_API_KEY="re_your_sending_key"
   EMAIL_FROM="Folio <folio@example.com>"
   ```

3. Sign in to a test account, enable email reminders, and use **Settings → Notifications → Test multi-channel delivery**. `EMAIL_FROM` is passed to Resend in full, with outer whitespace trimmed. The recipient is the signed-in account’s email. Verify acceptance in the channel results and delivery in Resend’s email log. Leaving the sender blank selects Resend’s `onboarding@resend.dev` test sender, which can only send to the address associated with your Resend account.

The settings test allows two eligible email attempts per account in a rolling 24 hours. A provider timeout can still mean Resend accepted a message, so it counts as an attempt. With email reminders disabled, a successful push skips email and uses no quota. Each test still attempts push and adds an in-app notification. Normal reminders, invitations and authentication emails use their existing delivery rules. Sending from a verified address works without a mailbox. To receive replies at that address, configure an inbox or forwarding with your mail host.
