# Folio — System Architecture

> Visual-first architectural blueprint for **Folio**: a personal-first productivity workspace unifying **Tasks**, **Markdown Notes**, **Durable Timed Reminders**, **Shared Projects (RBAC)**, **Real-Calendar Habit Tracking with Bidirectional Task Sync**, an **Accountability Circle** with dynamic per-monitor review windows, **Universal Operations Blueprints & Guided Execution Runs**, **Unified Chronological Activity Timelines**, and an **Env-Synced Operations Admin Portal**.

---

## Monorepo and assistant runtime

`apps/web` hosts the Next.js workspace, Better Auth sessions, and the ui-sdk assistant drawer. `apps/agent-api` hosts the Elysia API, model routing, tools, conversations, and approval lifecycle. `packages/contracts` defines their shared request and proposal shapes. `packages/core` owns workspace authorization, services, and repositories. `packages/db` owns the shared schema, connection and migrations. The workspace diagrams below cover the original 41 workspace tables. Migration `0016_ai_agent_phase_1.sql` adds the assistant and AI registry tables.

1. The web app validates the Better Auth session before minting a short-lived agent JWT. The agent runtime verifies its signature, issuer, audience and age and checks current account status and role against the database.
2. The browser submits the latest message. The runtime loads bounded conversation history from the owned thread, selects tool schemas for the request, and fetches workspace details through tools as needed. Browser tool continuations must match a pending server-recorded call and are bounded per turn.
3. The router selects providers based on model capabilities, quotas and health. It can retry a provider failure before the visible response commits when the tool work is safe to repeat. Recoverable tool errors stay in the conversation so the model can correct them.
4. A proposal is a draft. Approval checks current access and commits the proposal state, workspace writes, undo log and thread event together. Related task, assignee, note and reminder changes can share one approval, with individual items selectable where dependencies allow it. The note is stored as a regular note in the same project. Auto applies only clearly requested actions and sends untrusted reads and Operation drafts to review.
5. Undo checks for later edits and dependent activity before applying any reversal. Revisions to shared Operations, including ones with an active invitation, go to a private copy. Operation changes are scanned for secrets before approval and at execution.
6. The runtime dispatches scheduling and indexing after commit. Pending reminder dispatch can be reconciled from the database. Semantic search checks live access and returns current source text. Search preserves ranking for metadata edits, lowers the score for changed content until refresh, and indexes the current Operation step titles and bodies. Retrieval still returns bounded excerpts from the authorized live record.
7. External research pins the connection to the validated public address and retains TLS verification for the original hostname. The runtime screens web, collaborator and browser tool results before continuing with them in the model context.

```mermaid
flowchart LR
  Browser["Workspace and ui-sdk"] -->|"Session to short-lived JWT"| Web["Next.js /api/agent/token"]
  Browser -->|"Chat, approvals and UI tool results"| Agent["Elysia agent API"]
  Agent -->|"Bounded context and model tools"| Router["Model router and prompt guard"]
  Router --> Providers["Configured model providers"]
  Agent -->|"Authorized reads and atomic proposals"| Core["Shared workspace services"]
  Core --> DB[("Turso or local SQLite")]
  Agent -->|"Local ONNX search"| DB
```

Local development uses root `.env.local` as the shared fallback, with service-specific environment variables taking precedence. Both apps and the seed commands resolve `file:local.db` from the monorepo root. In deployment, supply the same primary database URL to the web app and agent service.

Deployment configuration and operator checks are in the [VPS setup guide](../infra/vps/README.md).

## 1. System Context & Edge Topology

Every request passes through a defense-in-depth edge boundary (`apps/web/next.config.ts` security headers + `cacheComponents: true` / `partialPrefetching: true` + `apps/web/src/proxy.ts` cache isolation) before hitting Partial-Prerendered or Dynamic App Router handlers, a strict SOLID domain core, pure zero-I/O domain engines, and decoupled persistence/workflow adapters. Public discovery routes (`/explore`, `/ops/[slug]` public, `/u/[handle]`) use native Next.js 16 `'use cache'` + `cacheTag()` / `updateTag()` strictly over stripped public DTOs, while all private routes (`/app/*`, `/api/*`, `/invite/*`, and unlisted `/ops/*?token=`) enforce `Cache-Control: private, no-store` and direct-Turso authorization.

```mermaid
flowchart TB
  subgraph Client["Client Runtime (Browser / Installed PWA)"]
    UI["Next.js React 19 UI — Warm Paper / Carbon Ink Mira, TanStack Query v5 + Zustand v5, Lazy Quick Capture & Recharts"]
    PWA["PWA Runtime — public /launch -> /app/inbox, ServiceWorkerRegistrar"]
    SW["Service Worker (/sw.js) — Public /launch Cache + Bundled Offline Document + Web Push Quick Actions (Zero Private Caching)"]
  end

  subgraph Edge["Vercel Edge & Next.js 16 Boundary"]
    HDR["apps/web/next.config.ts — cacheComponents + partialPrefetching, CSP, DENY, nosniff, staleTimes (60s/180s)"]
    PRX["apps/web/src/proxy.ts — Optimistic /app/* Guard + private, no-store on /app/*, /invite/* & /ops/*?token="]
  end

  subgraph App["Next.js App Router (cacheComponents + PPR)"]
    RSC["RSC Pages & Layouts (/, /explore, /ops/[slug], /u/[handle], /login, /app/*, /invite/*)"]
    ACT["Server Actions (apps/web/src/actions/) — Zod -> Auth -> Service -> updateTag() + Targeted Query Invalidation"]
    API["Route Handlers (/api/workspace/* x13 incl. operations & share, /api/admin/overview, /api/admin/ai, /api/agent/token, /api/auth, /api/inngest, /api/health)"]
  end

  subgraph Core["Shared Domain Core (packages/core) and Web Adapters"]
    DOM["Pure Domain Engines (packages/core/src/domain/) — Operations, Habit Analytics, Month-Lock Policy, Import & Comment Windows"]
    SVC["Shared services and web adapters — Tasks, Notes, Habits, Operations, Projects, Reminders, Accounts, Notifications, Preferences, Admin"]
    DAL["Scoped DAL & Direct-Turso Guards (React.cache requireSession/requireAdmin, resolveOperationAccess, public-operations-cache 'use cache', assertProjectRole, HabitMonitorReadDal, withDbRetry)"]
    PRV["Provider Ports (EventBus, NotificationChannel x3, RateLimiter x9, AuthEmailDispatcher)"]
  end

  subgraph Infra["Persistence & External Services"]
    DB[("Turso / libSQL (SQLite WAL) — 51 tables, primary and composite keys, FKs, CHECK & Partial Unique Indexes")]
    RDS[("Redis 3-Tier (Upstash -> ioredis -> Memory) — RateLimiter")]
    ING["Inngest v4 Durable Engine — 17 Functions, Plan-Safe Concurrency (default 5, crons 1) & LIMIT 200 Crons"]
    EXT["External Delivery & Identity (Resend, VAPID Web Push, Google OAuth)"]
  end

  UI --> HDR --> PRX --> RSC
  UI --> ACT
  UI --> API
  SW -->|"POST /api/reminders/quick-action"| API

  RSC --> DAL
  RSC --> SVC
  ACT --> SVC
  ACT --> PRV
  API --> SVC
  API --> PRV
  API <-->|"POST/PUT /api/inngest"| ING

  SVC --> DOM
  SVC --> DAL --> DB
  SVC --> PRV
  PRV --> RDS
  PRV --> ING
  PRV --> EXT
  ING --> DOM
  ING --> SVC
  ING --> DAL
  ING --> EXT
```

---

## 2. SOLID Clean Layering & Dependency Direction

Pure calculations live in `packages/core/src/domain/` and have no DB or network imports. Shared services accept injected repositories and providers. Web authorization and transport adapters live in `apps/web/src/server/`, and Drizzle schemas and migrations live in `packages/db/`. Integration tests use disposable SQLite databases and controlled provider transports.

```mermaid
flowchart LR
  subgraph Presentation["Presentation & Client State"]
    COMP["apps/web/src/components/ (Mira UI + useOptimistic + Lazy Dynamic Chunks)"]
    STATE["Client State Split: TanStack Query v5 (User-Scoped Server Cache) + Zustand v5 (Non-PII UI Chrome)"]
  end

  subgraph Boundary["App Boundary"]
    APP["apps/web/src/app/ (RSC Pages, Layouts, API Routes)"]
    ACTS["apps/web/src/actions/ (Zod Validation -> ActionResult)"]
  end

  subgraph Domain["Pure Domain & Service Orchestration"]
    PURE["packages/core/src/domain/ (Operations, Habit Analytics, Month Lock, Comment Policy)"]
    SVCS["packages/core/src/services/ + apps/web/src/server/services/ (Service Orchestration)"]
  end

  subgraph DataAndPorts["Data Access & Provider Ports"]
    DALS["packages/core/src/dal/ + apps/web/src/server/dal/ (Scoped Repositories and Access Guards)"]
    PORTS["packages/core/src/providers/ + apps/web/src/server/providers/ (EventBus, NotificationChannel, RateLimiter, AuthEmail)"]
  end

  subgraph Foundations["Schema & Concrete Adapters"]
    SCHEMA["packages/db/ (Drizzle schema, migrations 0000-0016, authoritative Turso or SQLite WAL, withDbRetry)"]
    ADAPT["External Adapters (Inngest v4, Resend, web-push, Upstash / ioredis / InMemory)"]
  end

  COMP --> STATE
  STATE -->|"GET /api/workspace/* (private, no-store)"| APP
  COMP --> ACTS
  COMP -.->|"Pure types/formatters"| PURE
  APP --> DALS
  APP --> SVCS
  ACTS --> SVCS
  SVCS --> PURE
  SVCS --> DALS
  SVCS --> PORTS
  DALS --> SCHEMA
  PORTS --> ADAPT
```

| Provider Interface | Concrete Implementations | Strict Responsibility |
| :--- | :--- | :--- |
| `EventBus` | `InngestEventBus`, `InMemoryEventBus` | Post-commit durable event emission with deterministic deduplication `id` |
| `NotificationChannel` (OCP) | `InAppNotificationChannel`, `WebPushNotificationChannel`, `EmailNotificationChannel` | Isolated per-channel delivery (`Promise.allSettled`, `404`/`410` auto-prune, email fallback) |
| `RateLimiter` (ISP) | `UpstashRateLimiter`, `IoRedisRateLimiter` (Lua), `InMemoryRateLimiter` | Sliding-window protection (`auth` 10/10m, `agent_token` 60/10m, `project_invite` 20/1h, `habit_monitor_invite` 20/1h, `habit_history_import` 150/10m, `habit_month_pin` 10/15m, `operation_invite` 20/1h, `operation_fork` 30/1h, `operation_flag` 30/1h) |
| `AuthEmailDispatcher` | `InngestAuthEmailDispatcher`, `ResendAuthEmailDispatcher`, `ConsoleAuthEmailDispatcher` | Verification & password-reset emails without logging raw tokens |

The settings action, test API and test worker share a per-account test-email quota on the database primary. One atomic libSQL batch expires old reservations and claims a slot if fewer than two attempts remain active in the rolling 24-hour window. A worker retry reuses its reservation and Resend idempotency key. In the settings test, opted-in email starts alongside push. Fallback email waits for push to finish.

---

## 3. Unified Entity-Relationship Model (51 Tables)

Entity IDs generally use ULIDs. Memberships use composite keys and outbox rows use deterministic event IDs. Timestamps use Unix milliseconds. Recurring events also retain IANA timezones and local calendar keys. Foreign keys specify cascading deletion or nulling according to ownership.

### 3A. Auth, Admin Audits, Projects, Tasks, Notes & Reminders (16 Tables)

```mermaid
erDiagram
  users {
    text id PK "ULID"
    text email UK
    boolean email_verified
    text role "user | admin (ADMIN_EMAILS synced)"
    boolean is_suspended "blocks sessions & access"
    text timezone "IANA default UTC"
    boolean email_reminders_enabled
  }
  admin_audit_logs {
    text id PK "ULID"
    text actor_user_id FK "nullable SET NULL -> users"
    text action "admin.roles_synced..user_suspended"
    text target_type "system | user | reminder | session"
    text target_id "nullable"
    text metadata_json
    integer created_at
  }
  sessions {
    text id PK
    text user_id FK "CASCADE"
    text token UK
    integer expires_at
  }
  accounts {
    text id PK
    text user_id FK "CASCADE"
    text provider_id
    text account_id
  }
  verifications {
    text id PK
    text identifier
    text value
    integer expires_at
  }
  projects {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text name
    text color_token
    boolean is_archived
  }
  project_members {
    text project_id PK "FK CASCADE"
    text user_id PK "FK CASCADE"
    text role "CHECK owner, editor, viewer"
    integer joined_at
  }
  project_invitations {
    text id PK "ULID"
    text project_id FK "CASCADE"
    text invited_by_id FK "CASCADE"
    text email
    text role "CHECK editor, viewer"
    text token_hash UK "SHA-256 hex"
    text status "CHECK pending..expired"
    integer expires_at
  }
  tasks {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text project_id FK "nullable CASCADE"
    text assignee_id FK "nullable SET NULL"
    text habit_id FK "nullable SET NULL -> habits"
    text habit_date_key "nullable YYYY-MM-DD"
    text status "CHECK todo, in_progress, done, archived"
    text priority "CHECK none, low, medium, high"
    integer due_at
    text position "Fractional key <= 32 chars"
  }
  notes {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text project_id FK "nullable CASCADE"
    text title
    text content
    text tags_json
    boolean is_pinned
  }
  project_activities {
    text id PK "ULID"
    text project_id FK "CASCADE"
    text actor_id FK "nullable SET NULL"
    text action
    text entity_type
    text entity_id
  }
  reminders {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text task_id FK "nullable CASCADE"
    text note_id FK "nullable CASCADE"
    integer remind_at "UTC ms"
    text timezone "IANA"
    text status "CHECK pending_far..cancelled"
    integer version "CHECK >= 1"
    integer dispatched_at "Outbox timestamp"
  }
  push_subscriptions {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text endpoint UK "Atomic UPSERT owner"
    text p256dh
    text auth
  }
  notifications {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text type
    text entity_type
    text entity_id
    boolean is_read
    text deep_link
    text delivery_key
  }
  notification_outbox {
    text id PK "Domain event ID"
    text actor_id FK "CASCADE"
    text envelope "Authenticated ciphertext"
    integer created_at
    integer quarantined_at "Nullable"
  }
  users ||--o{ notification_outbox : "queues"
  test_email_reservations {
    text user_id PK "FK CASCADE"
    text request_id PK "Shared with Resend idempotency key"
    integer reserved_at "Database UTC milliseconds"
  }
  users ||--o{ test_email_reservations : "reserves"

  users ||--o{ sessions : "holds"
  users ||--o{ accounts : "links"
  users ||--o{ projects : "owns"
  users ||--o{ project_members : "joins"
  projects ||--o{ project_members : "has"
  projects ||--o{ project_invitations : "issues"
  users ||--o{ project_invitations : "sends"
  users ||--o{ tasks : "creates"
  users ||--o{ tasks : "assigned"
  projects ||--o{ tasks : "contains"
  users ||--o{ notes : "authors"
  projects ||--o{ notes : "contains"
  projects ||--o{ project_activities : "audits"
  users ||--o{ project_activities : "triggers"
  users ||--o{ reminders : "owns"
  tasks ||--o{ reminders : "task_id CASCADE"
  notes ||--o{ reminders : "note_id CASCADE"
  users ||--o{ push_subscriptions : "registers"
  users ||--o{ notifications : "receives"
  users ||--o{ admin_audit_logs : "records"
```

### 3B. Habits Ledger, Day Ledger, Saved Views, Per-Month Rosters & Accountability Circle (16 Tables)

Anchored to `users`, `projects`, and `tasks(habit_id)` via strict cascading and `SET NULL` foreign keys. Includes Phase A–C habit extensions (`habit_day_entries` with `0 <= sleep_hours <= 24` & `1 <= energy <= 10` checks, `habit_excuse_ranges`, `habit_saved_views`, `undo_snapshots`, `habits` metadata columns `energy_need`/`place`/`tags_json`, and `habit_logs` `miss_reason`/`source`).

```mermaid
erDiagram
  users {
    text id PK "ULID"
    text timezone "Owner policy IANA TZ"
  }
  projects {
    text id PK "ULID"
  }
  tasks {
    text id PK "ULID"
    text habit_id FK "nullable SET NULL"
    text habit_date_key "nullable YYYY-MM-DD"
  }
  habit_tracker_settings {
    text user_id PK "FK CASCADE -> users"
    integer week_starts_on "CHECK 0 or 1"
    text default_comment_mode "weekly_window, interval_days, anytime"
    integer default_window_start_day "0..6"
    text default_window_start_time "HH:mm"
    integer default_window_end_day "0..6"
    text default_window_end_time "HH:mm"
    integer default_interval_days "nullable >= 1"
    text default_interval_anchor_date "nullable YYYY-MM-DD"
    integer default_interval_open_hours "default 24"
    boolean allow_reactions_when_locked
    text evening_checkin_time "nullable HH:mm"
  }
  habits {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text title
    text cadence_type "daily, specific_days, weekly_target"
    text scheduled_days_json "JSON int[0..6]"
    integer weekly_target_count "nullable 1..7"
    text start_date "YYYY-MM-DD"
    text preferred_time "nullable HH:mm"
    text linked_project_id FK "nullable SET NULL -> projects"
    boolean auto_sync_daily_task
    text position "Fractional key"
    boolean is_archived
  }
  habit_logs {
    text id PK "ULID"
    text habit_id FK "CASCADE"
    text user_id FK "CASCADE"
    text date_key "YYYY-MM-DD"
    text status "CHECK done, missed, skipped"
    text note
    boolean is_backfilled_late
  }
  habit_import_aliases {
    text id PK "ULID"
    text user_id FK "CASCADE"
    text habit_id FK "CASCADE"
    text source_title
    text normalized_title "UNIQUE(user_id, normalized_title)"
    text first_seen_date_key
    text last_seen_date_key
  }
  habit_month_rosters {
    text user_id PK "FK CASCADE -> users"
    text habit_id PK "FK CASCADE -> habits"
    text year_month PK "YYYY-MM"
    integer created_at
  }
  habit_month_locks {
    text user_id PK "FK CASCADE -> users"
    text year_month PK "YYYY-MM"
    text status "CHECK locked, unlocked_override"
    integer locked_at "nullable"
    integer unlocked_at "nullable"
    integer unlocked_until "nullable 30m window"
    text unlock_reason "nullable"
    integer unlock_count "CHECK >= 0"
    integer updated_at
  }
  habit_monitors {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text monitor_user_id FK "CASCADE"
    text scope "CHECK all, selected"
    text status "CHECK active, revoked"
    boolean use_custom_policy
    text custom_comment_mode "nullable override"
    integer custom_interval_days "nullable 2..30"
    integer custom_interval_open_hours "nullable 1..168"
    boolean custom_allow_reactions_when_locked
    integer revoked_at
  }
  habit_monitor_items {
    text monitor_id PK "FK CASCADE -> habit_monitors"
    text habit_id PK "FK CASCADE -> habits"
  }
  habit_monitor_requests {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text target_user_id FK "nullable CASCADE"
    text target_email "normalized lowercase"
    text token_hash UK "nullable SHA-256 hex"
    text scope "all, selected"
    text selected_habit_ids_json
    text proposed_policy_json
    text status "pending, accepted, declined, revoked, expired"
    integer expires_at
  }
  habit_weekly_snapshots {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text cycle_key "YYYY-Www or INT-..."
    text period_start_date
    text period_end_date
    text metrics_json "Per-habit metrics for scoped projection"
  }
  habit_comments {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text author_id FK "CASCADE"
    text cycle_key
    text target_date_key "nullable YYYY-MM-DD"
    text target_habit_id FK "nullable SET NULL -> habits"
    text parent_comment_id FK "nullable CASCADE -> habit_comments"
    text body
  }
  habit_reactions {
    text id PK "ULID"
    text owner_id FK "CASCADE"
    text author_id FK "CASCADE"
    text cycle_key
    text target_date_key "nullable YYYY-MM-DD"
    text reaction_type "CHECK ack, solid, push"
  }

  users ||--o| habit_tracker_settings : "configures"
  users ||--o{ habits : "tracks"
  projects ||--o{ habits : "links"
  habits ||--o{ tasks : "syncs daily task"
  habits ||--o{ habit_logs : "records"
  users ||--o{ habit_logs : "logs"
  users ||--o{ habit_monitors : "shares as owner"
  users ||--o{ habit_monitors : "monitors as peer"
  habit_monitors ||--o{ habit_monitor_items : "scopes"
  habits ||--o{ habit_monitor_items : "included in"
  users ||--o{ habit_monitor_requests : "invites"
  users ||--o{ habit_monitor_requests : "receives"
  users ||--o{ habit_weekly_snapshots : "caches cycle"
  users ||--o{ habit_comments : "board owner"
  users ||--o{ habit_comments : "authors"
  habits ||--o{ habit_comments : "referenced"
  habit_comments ||--o{ habit_comments : "replies"
  users ||--o{ habit_reactions : "board owner"
  users ||--o{ habit_reactions : "reacts"
```

### 3C. Universal Operations Blueprints, Collaboration RBAC, Social Graph & Step Flags (9 Tables)

Anchored to `users` (extended with unique nullable `@handle` & `bio`), `projects` (opt-in `share_with_project`), `habits`, `notes`, and `tasks(operation_id, operation_run_id)` with `ON DELETE SET NULL` safety so deleting an operation never orphans tasks or forked blueprints (`forked_from_id`).

```mermaid
erDiagram
  operations {
    text id PK "ULID"
    text owner_id FK "CASCADE -> users"
    text project_id FK "nullable SET NULL -> projects"
    boolean share_with_project "default false (opt-in)"
    text linked_habit_id FK "nullable SET NULL -> habits"
    text forked_from_id FK "nullable SET NULL -> operations"
    integer fork_count "default 0"
    text slug UK
    text domain "general..study"
    text visibility "private | unlisted | public"
    text unlisted_token_hash UK "nullable SHA-256 hex"
    integer current_version "CHECK >= 1"
    integer edit_version "Optimistic lock >= 1"
    integer review_cycle_days "nullable >= 1"
    integer last_verified_at "nullable UTC ms"
  }
  operation_versions {
    text id PK "ULID"
    text operation_id FK "CASCADE -> operations"
    integer version_number "UNIQUE(operation_id, version_number)"
    text variables_schema_json
    text prerequisites_json
    text steps_snapshot_json
    text change_summary
  }
  operation_reference_notes {
    text operation_id PK "FK CASCADE -> operations"
    text note_id PK "FK CASCADE -> notes"
  }
  operation_runs {
    text id PK "ULID"
    text operation_id FK "CASCADE -> operations"
    text version_id FK "Pinned CASCADE -> operation_versions"
    text runner_id FK "CASCADE -> users"
    text status "in_progress | completed | abandoned"
    text variables_values_json "Non-secret values ONLY"
    text prerequisites_checked_json
  }
  operation_run_steps {
    text id PK "ULID"
    text run_id FK "CASCADE -> operation_runs"
    text step_key "UNIQUE(run_id, step_key)"
    text status "pending | done | skipped | blocked"
    text note "nullable <= 500 chars"
  }
  operation_members {
    text operation_id PK "FK CASCADE -> operations"
    text user_id PK "FK CASCADE -> users"
    text role "CHECK collaborator | viewer"
    text granted_by_id FK "nullable SET NULL -> users"
  }
  operation_invitations {
    text id PK "ULID"
    text operation_id FK "CASCADE -> operations"
    text invited_by_id FK "CASCADE -> users"
    text target_user_id FK "nullable CASCADE -> users"
    text target_email
    text token_hash UK "nullable SHA-256 hex"
    text role "CHECK collaborator | viewer"
    text status "CHECK pending..expired"
    integer expires_at
  }
  operation_step_flags {
    text id PK "ULID"
    text operation_id FK "CASCADE -> operations"
    integer version_number "CHECK >= 1"
    text step_key
    text reporter_id FK "CASCADE -> users"
    text message
    text status "CHECK open | resolved"
    text resolved_by_id FK "nullable SET NULL -> users"
  }
  user_follows {
    text follower_id PK "FK CASCADE -> users"
    text following_id PK "FK CASCADE -> users (CHECK != follower_id)"
    integer created_at
  }

  operations ||--o{ operation_versions : "immutable snapshots"
  operations ||--o{ operation_reference_notes : "links notes"
  operations ||--o{ operation_runs : "executes"
  operation_versions ||--o{ operation_runs : "pins"
  operation_runs ||--o{ operation_run_steps : "tracks"
  operations ||--o{ operation_members : "grants RBAC"
  operations ||--o{ operation_invitations : "dual invites"
  operations ||--o{ operation_step_flags : "step feedback"
```

**Schema Guardrails:**
- **Zero Polymorphic FK Drift:** `reminders` enforces `CHECK ((task_id IS NOT NULL AND note_id IS NULL) OR (task_id IS NULL AND note_id IS NOT NULL))` for clean cascading deletes.
- **Self-Monitoring & Ledger Uniqueness:** `habit_monitors` enforces `CHECK (owner_id != monitor_user_id)` and `UNIQUE(owner_id, monitor_user_id)`; `habit_logs` enforces `UNIQUE(habit_id, date_key)`; `habit_weekly_snapshots` enforces `UNIQUE(owner_id, cycle_key)`.
- **Nullable-Safe Partial Unique Indexes:** Because SQLite treats `NULL != NULL` in standard unique indexes, `habit_reactions` uses two partial unique indexes: `(owner_id, author_id, cycle_key, target_date_key, reaction_type) WHERE target_date_key IS NOT NULL` and `(owner_id, author_id, cycle_key, reaction_type) WHERE target_date_key IS NULL`.
- **Hot-Path Composite Indexes:** `reminders(status, dispatched_at, updated_at)`, `reminders(status, remind_at)`, `tasks(habit_id, habit_date_key)`, `habits(is_archived, preferred_time)`, `habit_logs(user_id, date_key)`, `habit_monitors(monitor_user_id, status)`, `habit_comments(owner_id, cycle_key, created_at)`.

---

### 3D. Assistant and AI registry (10 tables)

```mermaid
erDiagram
  USERS ||--o{ AGENT_THREADS : owns
  AGENT_THREADS ||--o{ AGENT_MESSAGES : contains
  AGENT_THREADS ||--o{ AGENT_PROPOSALS : contains
  AGENT_PROPOSALS ||--o{ AGENT_ACTION_LOGS : records
  USERS ||--o{ WORKSPACE_EMBEDDINGS : owns
  AI_PROVIDERS ||--o{ AI_PROVIDER_CREDENTIALS : authorizes
  AI_PROVIDERS ||--o{ AI_MODELS : offers
  AI_MODELS ||--o{ AI_ROUTING_RULES : routes
  AI_QUOTA_SETTINGS { string id PK }
```

The runtime keeps HTTP, provider adapters, persistence and workspaces outside its domain and use-case layers. Server tools handle authenticated reads and proposals. The ui-sdk browser tools read and stage visible controls, with approvals enforced by the API for durable writes. The router retries provider failures before a visible reply or write and preserves recoverable tool errors in thread history.

Proposal approval and Undo claim their records and mutate workspace state in one transaction. Side effects dispatch after commit. Auto mode requires a clear request and sends shared free-form changes, untrusted-source results, and Operation changes through review. Draft revisions use the current edit version, a secret scan and a private copy for shared Operations.

The embedding adapter resolves current entity content and live permissions from the database. It writes only the source version it embedded. Searches use live excerpts and skip stale vectors for ranking while a bounded refresh runs. Web research checks resolved addresses, pins outbound connections, and screens excerpts and titles.

## 4. Request Lifecycle, Auth & Multi-Tenant Isolation

Every authenticated read and mutation enforces defense-in-depth directly against Turso—never trusting proxy cookies or cached Redis values for security—and keeps external network I/O strictly outside SQLite transactions.

```mermaid
sequenceDiagram
  autonumber
  actor User as Browser / PWA
  participant Proxy as apps/web/src/proxy.ts
  participant Action as Server Action / RSC / Route
  participant Guard as Direct-Turso DAL Guards
  participant Service as Domain Service
  participant Turso as Turso / libSQL
  participant Ext as Inngest / Redis / Resend

  User->>Proxy: Request /app/* or /invite/*
  Proxy-->>User: Attach Cache-Control private, no-store (redirect /app/* if no cookie)
  Proxy->>Action: Forward to cacheComponents RSC (<Suspense> shell) / Action / Route

  Action->>Action: Zod schema validation
  Action->>Guard: requireSession() via Better Auth (cookie cache disabled)
  Guard->>Turso: Validate live session & non-suspended user (React.cache per-request)
  alt Unauthenticated or Suspended
    Guard-->>User: 401/403 or Redirect /login (or /login?error=suspended)
  end

  Action->>Service: Invoke domain query or command
  Service->>Guard: assertProjectRole() / canUserReadEntity() / resolveOperationAccess() / assertActiveHabitMonitor()
  Guard->>Turso: Direct single-RTT JOIN or PK lookup (zero Redis auth caching)
  alt Unauthorized, Revoked, or Cross-Tenant IDOR
    Guard-->>User: 403 ForbiddenError / 404 NotFoundError (private op isolation)
  end

  Note over Service,Turso: Perform dependent DB mutations on the transaction handle
  Service->>Turso: withDbRetry() -> BEGIN ACID transaction
  Service->>Turso: Tenant-scoped or selective-scope query/mutation (HabitMonitorReadDal strips unshared habits)
  Turso-->>Service: COMMIT

  Service->>Ext: Dispatch queued domain events after commit
  Action-->>User: ActionResult + targeted updateTag() (public 'use cache' only) + client query invalidation
```

**Authentication & Tenant Security Controls:**
- **Live revocation and suspension.** Better Auth joins the session to the current user with cookie caching disabled. React memoizes the read within the request. The next protected request checks fresh state. Sensitive admin operations additionally enforce verified email, suspension and the current allowlist.
- **Environment-Gated Providers (Google-Only in Production):** Better Auth runs **Google OAuth exclusively in production** (`NODE_ENV === "production"`, hiding email/password UI, redirecting `/register`, `/forgot-password`, `/reset-password`, and `/verify-email` to `/login`, disabling `emailAndPassword`, and returning `403 AUTH_METHOD_DISABLED` on credential API endpoints) while keeping **both Email/Password and Google OAuth** active in local development. Better Auth enforces lowercase email normalization, `requireEmailVerification: true`, `revokeSessionsOnPasswordReset: true`, `HttpOnly` / `SameSite=Lax` / `Secure` (prod) cookies, per-IP + per-email auth rate limiting (`Retry-After` + `X-RateLimit-*` headers on `429`), and open-redirect sanitization (`sanitizeCallbackUrl`).
- **Env-Driven Admin Role Sync & Zero-Discovery Portal (`/app/admin`):** `ADMIN_EMAILS` (comma-separated allowlist, fail-closed when unset/empty) is reconciled automatically across 3 layers: Next.js Node boot (`apps/web/src/instrumentation.ts`), Better Auth `databaseHooks.user.create/update` (paired with `input: false` on `role` and `isSuspended` to block mass-assignment), and `requireAdmin()`. Matching **verified** users are promoted to `role = "admin"` and any admin removed from `ADMIN_EMAILS` is immediately demoted back to `role = "user"` without re-login. Non-admins never see the sidebar link, receive HTTP `404` on `/app/admin`, and receive HTTP `403` (`private, no-store`) on `/api/admin/overview` and admin Server Actions. Suspended users (`isSuspended = true`) have all sessions revoked, public `'use cache'` entries immediately invalidated, and are blocked in `requireSession()`. Every operational admin action appends an immutable record to `admin_audit_logs` (`target_type`: `system | user | reminder | session`) while enforcing a privacy boundary (aggregated KPIs, 14-day Recharts trends, live subsystem probes, and user metadata only — never exposing private task/note/habit bodies).
- **Account Takeover, IDOR & Anti-SSRF Prevention:** `databaseHooks.account.create.before` ([auth-policy.ts](../packages/core/src/policies/auth-policy.ts)) rejects OAuth auto-linking into any pre-existing unverified credential account (`emailVerified === false`); `updateMemberRole` strictly updates existing members only; Quick-Pick invites validate `targetUserId` against an authoritative server-side allowlist (followers, circle, or shared project co-members); Smart Dual Invites return uniform anti-enumeration responses (never exposing `inviteUrl`, `tokenHash`, or `targetUserId`); unauthenticated invite previews never serialize plaintext invitee emails; Web Push endpoints enforce strict `https://` + trusted push-service hostname allowlist (anti-SSRF); and `OperationRunService` gates `referenceNotes` strictly to owners while re-checking live operation access on every run read/mutation.
- **Zero-Leak Selective Scope:** `DrizzleHabitMonitorReadDal` resolves `habit_monitors` + `habit_monitor_items` in Turso first and filters habits, logs, analytics, snapshots, and `target_habit_id` comments to `allowedHabitIds` before returning a payload—unshared habits never cross the DAL boundary.

---

## 5. Durable Automation Engine: Reminders, Habit Nudges & Review Digests

All asynchronous scheduling and background sweeps run on **Inngest v4** (`17` registered functions in [registry.ts](../apps/web/src/server/inngest/registry.ts), served via [route.ts](../apps/web/src/app/api/inngest/route.ts)) with deterministic deduplication IDs, bounded `LIMIT 200` pagination inside `step.run()`, singleton cron concurrency (`1`), configurable worker concurrency (`INNGEST_CONCURRENCY_LIMIT`, default `5` for Inngest Free Plan), and `retries: 4`. Operations Phase 2 adds `operationStalenessAuditCronFn` (`0 7 * * *`, singleton `1`, `LIMIT 200` pagination) → `deliverOperationStalenessNudgeFn` (`op-stale-${id}-${bucket}` dedup), `sendOperationInviteInAppFn` (in-app invites + step-flagged alerts), and `sendOperationInviteEmailFn` (7-day external invite emails via Resend).

Invitations, comments and operation flags enqueue their event inside the domain transaction. The worker acknowledges acceptance before the producer deletes the encrypted row. The cron retries outstanding events with the same ID. Configured provider deduplication windows are finite. A recorded reminder `sent` timestamp denotes the database claim. Per-channel results distinguish bell insertion, push-service acceptance, email submission and a skipped channel.

### 5A. Hybrid Reminder State Machine & Outbox Reconciliation

```mermaid
stateDiagram-v2
  [*] --> pending_far : remindAt > now + 14d
  [*] --> scheduled : remindAt <= now + 14d (dispatched_at = NULL)

  pending_far --> scheduled : Daily UTC Sweeper (LIMIT 200 batches)
  pending_far --> cancelled : User cancels or parent completed/deleted

  scheduled --> scheduled : Reschedule or Snooze <= 14d (version + 1, dispatched_at = NULL)
  scheduled --> pending_far : Reschedule > 14d (version + 1)
  scheduled --> sent : Atomic claimForDelivery (status = scheduled, version = N)
  scheduled --> cancelled : Cancelled, task done, deleted, or access revoked

  sent --> cancelled : All channels lost access before dispatch, same claim
  sent --> scheduled : Snooze from Notification Bell or Service Worker (version + 1)
```

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Svc as ReminderService
  participant Turso as Turso / libSQL
  participant Cron as Reconciler (*/5m) & Sweeper (0 0 * * *)
  participant Sched as scheduleReminderFn (concurrency 5, retries 4)
  participant Ch as In-App / Web Push / Email

  User->>Svc: Create or Snooze reminder (<= 14d)
  Svc->>Turso: ACID tx: canUserReadEntity() -> persist status=scheduled, dispatched_at=NULL, version=V
  Turso-->>Svc: COMMIT

  Svc->>Sched: Post-commit inngest.send(id = reminder-sched-{id}-v{V})
  alt Emit succeeds
    Svc->>Turso: markDispatched(id, V, now) -> stamp dispatched_at
  else Transient Inngest outage
    Cron->>Turso: Every 5m: SELECT scheduled rows WHERE dispatched_at IS NULL LIMIT 200
    Cron->>Sched: Batched deterministic inngest.send()
    Cron->>Turso: Stamp dispatched_at
  end

  Note over Sched: cancelOn app/reminder.cancelled or app/reminder.rescheduled
  Sched->>Sched: step.sleepUntil(remindAt)
  Sched->>Turso: Step 1: canUserReadEntity(userId, taskId or noteId)

  alt Access revoked while sleeping
    Sched->>Turso: cancelIfRevoked(id, V) -> status = cancelled (ZERO dispatch)
  else Still authorized
    Sched->>Turso: Step 2: Atomic UPDATE SET status=sent WHERE id=? AND status=scheduled AND version=V RETURNING *
    alt Claimed atomically (1 row)
      Sched->>Ch: Steps 3-6: Load scoped title -> InApp + WebPush (prune 404/410) + Email fallback
    end
  end
```

### 5B. Habit Nudges & Accountability Review Open Digests

```mermaid
flowchart TB
  subgraph Nudges["Habit Nudges (Every 15 Minutes — */15 * * * *)"]
    NCron["habitNudgeDispatcherFn — LIMIT 200 paginated step.run()"] --> NWin["Match user IANA TZ 15m bucket (habit.preferredTime or eveningCheckinTime)"]
    NWin --> NEmit["Emit app/habit.nudge (id = habit-nudge-{userId}-{dateKey}-{slot})"]
    NEmit --> NDel["deliverHabitNudgeFn (concurrency 5, retries 4)"]
    NDel --> NDedup["DB dedup check + live re-verify still active & unlogged today"]
    NDedup --> NCh["InApp + WebPush + Email -> /app/habits"]
  end

  subgraph Digests["Review Window Open Digests (Hourly — 0 * * * *)"]
    DCron["habitReviewDigestCronFn — LIMIT 200 active monitor pairs"] --> DEval["resolveEffectivePolicy() + evaluateCommentWindow(ownerTZ)"]
    DEval --> DLook{"Opened within 65m lookback?"}
    DLook -->|Yes| DEmit["Emit app/habit.review_digest (id = habit-review-open-{monitorId}-{cycleKey})"]
    DEmit --> DDel["deliverHabitReviewDigestFn (concurrency 5, retries 4)"]
    DDel --> DVerify["DB dedup + live Turso check status='active'"]
    DVerify --> DSnap["Upsert habit_weekly_snapshots -> compute % strictly over allowedHabitIds"]
    DSnap --> DCh["InApp + WebPush + Email -> /app/habits/circle/{ownerId}"]
  end

  subgraph AsyncMail["Event-Driven Circle & Auth Delivery (concurrency 5, retries 4)"]
    EV["sendAuthEmailFn · sendTestReminderFn · sendProjectInviteFn · sendHabitMonitorRequestFn · sendHabitMonitorInviteFn · sendHabitCommentNotificationFn"]
  end
```

**Cascade Cancellation on Delete:** Before deleting any task, note, project, or user account, services collect all active `scheduled` reminders across all affected members inside the transaction, commit the cascading SQLite delete, and emit batched `app/reminder.cancelled` events afterward.

---

## 6. Collaboration, Habits Sync & Accountability Circle

### 6A. Shared Projects RBAC & Cryptographic Invitations

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  actor Invitee
  participant RL as RateLimiter (project_invite 20/hr)
  participant InvSvc as ProjectInviteService
  participant Turso as Turso / libSQL
  participant Mail as sendProjectInviteFn

  Owner->>InvSvc: Invite email as editor or viewer
  InvSvc->>Turso: assertProjectRole(projectId, ownerId, owner)
  InvSvc->>RL: limit(project_invite, ownerId)
  InvSvc->>InvSvc: CSPRNG 32B base64url token -> SHA-256 token_hash
  InvSvc->>Turso: ACID tx: reject duplicates -> INSERT token_hash (7d TTL) + activity + encrypted outbox event
  InvSvc->>Mail: Post-commit app/project.invited
  Mail-->>Invitee: Email when configured, bell and eligible push devices for verified matching accounts
  InvSvc-->>Owner: Return one-time copyable /invite/[rawToken]

  Invitee->>InvSvc: GET /invite/[rawToken] (private, no-store)
  InvSvc->>Turso: Lookup SHA-256(rawToken) -> non-sensitive preview
  Invitee->>InvSvc: Accept invitation (verified matching email)
  InvSvc->>Turso: withDbRetry() -> ACID UPDATE SET status=accepted WHERE status=pending AND expires_at > now RETURNING *
  alt 1 row claimed
    InvSvc->>Turso: INSERT project_members + INSERT project_activities
  else 0 rows (replayed or concurrent race)
    Turso-->>Invitee: 409 ConflictError (strictly 1 winner)
  end
```

| Capability | `owner` | `editor` | `viewer` | Non-Member |
| :--- | :---: | :---: | :---: | :---: |
| View tasks, notes & activity feed | Yes | Yes | Yes | `403` |
| Attach, snooze & cancel **own private reminders** on project items | Yes | Yes | **Yes** | `403` |
| CRUD project tasks, notes & member task assignments | Yes | Yes | `403` | `403` |
| Project settings, archive/delete, invites & member role management | Yes | `403` | `403` | `403` |
| Access another user's personal Inbox tasks or unlinked notes | `403` | `403` | `403` | `403` |

### 6B. Task ↔ Habit ACID Sync, Smart Dual Invites & Dynamic Comment Windows

```mermaid
flowchart TB
  subgraph Sync["Two-Way ACID Task <-> Habit Sync"]
    HLog["HabitService.logHabitDay(habitId, dateKey, done/missed/skipped)"] --> HTx["ACID tx: upsert habit_logs(habit_id, date_key) + sync linked tasks(habit_id, habit_date_key)"]
    TTog["TaskService.toggleTaskComplete(taskId)"] --> TCheck{"task.habitId && task.habitDateKey?"}
    TCheck -->|Yes| TTx["ACID tx: update task status + upsert/remove habit_logs row (never recurses)"]
    Auto["Habit with autoSyncDailyTask = true"] --> Lazy["Lazily materialize today's task on /app/today or /app/habits read"]
  end

  subgraph DualInvite["Smart Dual Monitor Invitations (Anti-Enumeration)"]
    InvReq["Owner invites via Quick-Pick Collaborator OR Email (rate limit 20/hr)"] --> Match{"Existing verified user?"}
    Match -->|Yes| PathA["In-App Request: target_user_id set, token_hash NULL -> app/habit.monitor_requested"]
    Match -->|No| PathB["External Token Invite: CSPRNG 32B -> SHA-256 token_hash (7d TTL) -> /invite/habit/[token]"]
    PathA --> Uniform["Return uniform non-enumerating status to Owner"]
    PathB --> Uniform
    PathA --> Acc["Atomic Conditional Accept: UPDATE status='accepted' WHERE status='pending' RETURNING *"]
    PathB --> Acc
    Acc --> Mon["Upsert habit_monitors(status='active') + habit_monitor_items + apply proposedPolicy"]
  end

  subgraph Policy["Dynamic Comment-Window Enforcement (Owner IANA TZ)"]
    Post["Monitor submits Comment / Reply / Reaction"] --> LiveCheck["Direct Turso check: habit_monitors.status = 'active'"]
    LiveCheck --> Res["resolveEffectivePolicy(habit_tracker_settings, monitor.useCustomPolicy)"]
    Res --> Eval["evaluateCommentWindow(weekly_window | interval_days | anytime, ownerTZ, now)"]
    Eval --> Open{"Window open?"}
    Open -->|Yes| SaveC["ACID tx: persist habit_comments (scoped target_habit_id) -> emit app/habit.comment_posted"]
    Open -->|No| RejectC["Comment/Reply -> 403 CommentWindowClosedError (returns nextOpensAt)"]
    Open -->|"No + Reaction"| ReactAllow{"allowReactionsWhenLocked?"}
    ReactAllow -->|Yes| SaveR["Toggle monochrome reaction (ack | solid | push)"]
    ReactAllow -->|No| RejectR["403 CommentWindowClosedError"]
  end
```

**Honest Analytics, Per-Month Rosters & History Import Invariants (`habit-analytics.ts`, `habit-import.ts`, `habit-evolution.ts`):**
- Real calendar lengths (28–31 days with leap-year Feb 29), **elapsed-to-date denominators** (future days excluded), mid-month `startDate` clamping, `'skipped'` rest passes excluded from denominators without breaking streaks, and `'weekly_target'` habits capped at `weeklyTargetCount` per calendar week.
- **Per-Month Curated Rosters (`habit_month_rosters`), Dynamic Month Locking (`habit_month_locks`), Habit Metadata, Saved Views & `/app/day/[date]` Day Ledger:** Each month (`YYYY-MM`) maintains its own enrolled habit roster so switching between months displays and scores ONLY that month's habits; entering a new month offers 1-click carry-over or customization from the previous month without altering prior months' history; and future months (`> currentMonth`) are strictly clamped/rejected across UI, API, and Service layers until they begin. Habits carry optional metadata (`energy_need`, `place`, `tags_json`) powering 6 read-only built-in + lazily-materialized custom Saved Views (`habit_saved_views`, plus the `Low-energy day` quick filter on `/app/today`), single-tap miss reasons (`habit_logs.miss_reason`), range-based excusing (`habit_excuse_ranges`), and a dedicated `/app/day/[date]` Day Ledger (`habit_day_entries` created lazily only on actual field changes, with energy, sleep hours, day notes, rotating reflection prompts, computed day/month/week rollups, and month-lock enforcement). Completed months can be locked manually on their final day (`closing_today`) or during the configurable grace window (`month_lock_grace_days`, default `3` days, `0–14`), and deterministically auto-lock once the grace window expires (`evaluateMonthLockState`, zero cron drift). Optional 4–6 digit Accountability PINs are hashed server-side with asynchronous Node `crypto.scrypt` + per-user CSPRNG salt + 5-attempt / 15-minute lockout (`sanitizeHabitTrackerSettings` never serializes hashes/salts to clients) and gate a timed 30-minute temporary unlock window (`unlocked_temp`) with integrity counters surfaced in Accountability Circle views.
- **Timeout-Proof Chunked Excel/CSV History Migration (`POST /api/workspace/habits/import-history`, `habit_import_aliases`):** Strictly restricted to validated `.xlsx` (OOXML ZIP magic-byte checked, lazy-loaded `read-excel-file/browser`, CSP `worker-src 'self' blob:`), `.csv`, and `.txt` files (max 10 MB), supporting 1-sheet or multi-year workbooks up to 50,000 marks via a 2-phase pipeline (`phase: "prepare"` reconciles habits, `startDate` backfill, archival & aliases + verifies month locks; `phase: "chunk"` streams ≤ 1,500 compact `[habitId, dateKey, status]` tuples per sub-second Turso `db.batch()` request with non-null micro-note preservation, 1-query linked-task short-circuit, live progress bar, and idempotent resume on failure). Manually locked months always block imports; calendar-age auto-locked months support initial backfill with explicit user confirmation.

---

## 7. Client State Architecture, SEO, PWA Lifecycle & Shared-Device Hygiene

Workspace query data is scoped to the signed-in user. Local UI preferences and ephemeral selections live in Zustand.

- **Server state.** TanStack Query uses keys rooted at `["workspace", userId, ...]`. Workspace pages seed queries from their server render and prefetch on hover or focus. Previous month data for a monitored user stays within the same owner and clears on an access error. The shell remounts on account change. Mutations and Service Worker events invalidate related queries. The bell shows the full SQL unread count alongside the most recent 20 rows.
- **Unified Chronological Activity Timelines (`apps/web/src/components/workspace/activity-timeline.tsx`):** A shared Warm Paper / Carbon Ink vertical day-grouped timeline component (`Today` / `Yesterday` / date headers, semantic tone nodes, actor initials, tabular/relative timestamps, category filter pills, and optional deep-link `Inspect` buttons) powers Project Detail (`Activity` tab with click-to-open `440px` Detail Sheet), the Admin Portal (`Activity Timeline` tab aggregating audits, signups, project milestones, and reminder deliveries), Reminders (`Recently triggered` newest-first day-grouped timeline), Accountability Circle (`Cycle Review` threaded spine), and the Notification Bell popover rail.
- **Client UI State, Performance & Streaming (`apps/web/src/stores/workspace-ui-store.ts`, `apps/web/src/app/app/layout.tsx`):** Zustand persists **only** harmless, non-PII layout preferences (`railCollapsed` mirrored to cookie `folio-rail-collapsed` for 0 CLS, `habitsScoringMode`, `habitsShowArchived`) under `folio-ui-prefs` with `skipHydration: true`. Ephemeral session state (`activeDetail`, `projectActiveTabs`, `quickCaptureOpen`, `mobileMenuOpen`, `isOnline`) resets on sign-out, login, and `userId` transitions. Heavy surfaces are code-split per route (zero multi-route query barrels, `chrono-node/en`, lazy `next/dynamic` `DetailSheet`, `QuickCaptureDialog`, `SafeMarkdown`, Habit dialogs, and Recharts), `HabitsMatrix` uses a single hoisted `<Popover>` + `React.memo` rows/cells, and Next.js 16 `cacheComponents: true` routes wrap dynamic/session/URL reads inside explicit `<Suspense>` streaming shells with zero root `<Suspense fallback={null}>`.
- **Public landing, SEO and installed PWA.** The public `/` page renders its content on the server, with local state for the sample workspace. The workflow tour uses native radio controls. The filament canopy and orbit sculpture use theme-adaptive inline SVG vector graphics in Warm Paper (Light) and Carbon Ink (Dark), with GPU-composited CSS motion that pauses offscreen and when backgrounded, one-time viewport reveals, and full reduced-motion support. The page shares the app theme and includes `WebApplication` JSON-LD, dynamic Open Graph and Twitter images, a sitemap, robots directives, and a canonical URL. Private `/app/*` and `/invite/*` routes emit `noindex, nofollow, nocache`. The installed PWA keeps manifest ID and scope `/` and starts at the public `/launch` document. After its first paint it opens `/app/inbox`, where the normal session checks apply. Standalone visits to `/` open the inbox. The installed app maps `/explore` to the workspace Explore tab and opens shared blueprint and creator URLs under `/app/explore`, preserving the unlisted link token. Workspace loaders check the current session and share the visibility checks and public projections with the browser pages. iOS startup images in `apps/web/public/splash/` are selected by display size, orientation and system appearance.

```mermaid
flowchart TB
  subgraph Push["Shared-Device Sign-Out, Cache Wipe & Web Push Hygiene"]
    SO["performSecureSignOut() (try/finally)"] --> CacheWipe["cancelAndClearBrowserQueryClient() + clearAllOfflineRunCaches() + clearAllEphemeralRunSecrets() + resetSessionState()"]
    CacheWipe --> SWCheck["navigator.serviceWorker.ready -> pushManager.getSubscription()"]
    SWCheck --> DelServer["removePushSubscriptionAction() — DELETE WHERE user_id=? AND endpoint=?"]
    DelServer --> Unsub["subscription.unsubscribe()"]
    Unsub --> BASignOut["authClient.signOut() -> hardNavigateAfterSignOut('/login')"]

    SubB["User B subscribes on same device"] --> Upsert["Atomic SQLite UPSERT — ON CONFLICT(endpoint) DO UPDATE SET user_id = User B"]
  end

  subgraph Order["Fractional Ordering (Tasks & Habits)"]
    Reord["create / reorder — ORDER BY position ASC, id ASC"] --> Len{"key.length > 32?"}
    Len -->|No| SaveKey["Persist O(1) fractional position key (computed inside tx)"]
    Len -->|Yes| Rebal["Transactional bulk CASE rebalancePositions() — compact base-36 keys in rank order"]
  end

  subgraph Offboard["Safe Account Offboarding"]
    DelAcc["AccountService.deleteAccount(userId)"] --> Sole{"Sole owner of shared project with members?"}
    Sole -->|Yes| Block["400 ValidationError (transfer or delete shared project first)"]
    Sole -->|No| Sweep["ACID tx: reassign co-owned projects -> collect scheduled reminders & public slugs -> DELETE user (applies per-table FK actions) -> bust public 'use cache' -> emit cancellations"]
  end
```

---

## 8. Core Production Invariants

| Domain | Enforced Invariant |
| :--- | :--- |
| **Transaction boundaries and indexing** | Dependent mutations share a Drizzle transaction and provider calls occur after commit. File-backed SQLite uses WAL. A dedicated reader serves SELECTs. Local mutations and reconnect requests queue behind an interactive transaction through commit, rollback or close. A native lock error marks the writer for recovery after the transaction releases it. Both handles initialize lazily with explicit foreign keys and local durability settings. The application and migrations use the authoritative primary when a legacy sync URL is present. Bounded retries cover transient lock errors. |
| **Conditional writes and locks** | Project invites, habit/operation invites, reminder delivery claims, PIN failure lockouts (`pin_failed_attempts + 1`), and month unlocks (`unlock_count + 1`) execute single atomic conditional SQL `UPDATE/INSERT ... RETURNING *` statements; weakening month-lock settings requires current PIN verification. |
| **Delivery and retries** | Scheduled reminders reconcile using their dispatch timestamp and version. Invitation, comment and flag events use encrypted outbox rows in the originating transaction. The five-minute cron retries pending pages and quarantines unreadable ciphertext once. An administrator can retry it after restoring the matching key or explicitly purge entries quarantined for at least 14 days. Both actions are audited. A unique per-user delivery key suppresses duplicate bell entries. External delivery uses provider acceptance and retry semantics. |
| **Authorization and query scope** | Better Auth `cookieCache` is disabled; `assertProjectRole()`, `canUserReadEntity()`, `resolveOperationAccess()`, and `habit_monitors` checks always hit Turso directly (zero Redis security cache); `TaskRepository` and `WorkspaceRepository` enforce active `project_members` checks on all project tasks; `DrizzleHabitMonitorReadDal` strictly projects `allowedHabitIds`; `OperationRunService` gates `referenceNotes` strictly to owners and re-checks access on every run read/mutation. |
| **Anti-Enumeration & Anti-SSRF** | Both Habit Monitor and Operation email invites return uniform non-enumerating responses (never returning `inviteUrl`, `tokenHash`, or `targetUserId`); unauthenticated invite previews never expose raw invitee emails; Quick-Pick invites enforce a server-side allowlist; Web Push endpoints enforce `https://` + trusted push-service hostname allowlist; all `429` responses emit `Retry-After` and `X-RateLimit-*` headers. |
| **Read paths** | The sidebar issues one read batch. SQL filters smart-view tasks by due date, authorized reminders and membership before transferring rows. Public lists use bounded queries. Some habit board loads may materialize daily tasks through the service. |
| **Edge & Client Cache Isolation** | Public discovery routes (`/explore`, `/ops/[slug]` public, `/u/[handle]`) leverage Next.js 16 `cacheComponents: true` + native `'use cache'` (`cacheTag` + `updateTag`/`revalidateTag(..., 'max')`) strictly over stripped public DTOs; ZERO `unstable_cache` is used. Every `/app/*`, `/invite/*`, `/api/*`, and unlisted `/ops/*?token=` response enforces `Cache-Control: private, no-store` alongside strict CSP & `X-Frame-Options: DENY`. Service Worker (`apps/web/public/sw.js`) stores only the self-contained `/launch` document in Cache Storage and refreshes it in the background. The installed worker imports the offline document from `/pwa-offline.js`. The browser checks the imported script for updates with the worker, and the offline screen remains accessible after Cache Storage eviction while the worker registration exists. Workspace pages load from the network. A stalled workspace or sign-in navigation shows Retry after eight seconds waiting for response headers. An explicit retry allows thirty seconds. Cancelling the original navigation cancels the worker fetch when the browser signals it. TanStack Query keys are user-scoped (`["workspace", userId, ...]`), Zustand persists zero PII, and `performSecureSignOut()` clears QueryClient + offline runs + ephemeral RAM secrets + Zustand + push subscription + hard-navigates to `/login`. |
| **Design System & Scope** | `shadcn/ui` **Mira** in Warm Paper (Light) and Carbon Ink (Dark) honoring OS `prefers-color-scheme` by default, WCAG AA contrast (including dark-mode Recharts ticks), `Geist` + `Geist Mono tabular-nums`, zero glassmorphism, `>= 36px` mobile / `28px` desktop targets, Skip-to-main-content landmark focus, reduced-motion compliance, and strictly in-app sharing (zero PNG/canvas/image-card exports). |
