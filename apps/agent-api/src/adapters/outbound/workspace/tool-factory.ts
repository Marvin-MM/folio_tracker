import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  CreateHabitProposalSchema,
  CreateNoteProposalSchema,
  CreateProjectProposalSchema,
  UpdateHabitProposalSchema,
  UpdateNoteProposalSchema,
  UpdateProjectProposalSchema,
  CreateOperationDraftProposalSchema,
  OperationMetadataPatchSchema,
  ReviseOperationDraftProposalSchema,
  HabitCheckInProposalSchema,
  HabitMonthRolloverProposalSchema,
  PROPOSAL_HABIT_CADENCES,
  PROPOSAL_OPERATION_DIFFICULTIES,
  PROPOSAL_OPERATION_DOMAINS,
  TaskActionsProposalSchema,
  HabitAnalyticsRangeInputSchema,
  WorkspaceBundleInputSchema,
  WorkspaceAnalyticsInputSchema,
  WorkspaceReadInputSchema,
  uiActInputSchema,
  uiQueryInputSchema,
  uiSnapshotInputSchema,
  type HabitAnalyticsRangeResult,
  type ProposalToolOutput,
  type WorkspaceAnalyticsInput,
  type WorkspaceReadInput,
} from "@repo/contracts";
import {
  scanOperationForSecrets,
  type OperationPrerequisite,
  type OperationStep,
  type OperationVariable,
} from "@repo/core/domain/operations";
import {
  parseScheduledDaysJson,
  shiftYearMonth,
} from "@repo/core/domain/habit-analytics";
import type { SearchVectorsUseCase } from "../../../application/ports/inbound/search-vectors-use-case";
import type { AiRegistryPort } from "../../../application/ports/outbound/ai-registry-port";
import type { AgentThreadRepositoryPort } from "../../../application/ports/outbound/agent-thread-repository-port";
import type { PromptGuardPort } from "../../../application/ports/outbound/prompt-guard-port";
import type { QuotaPort } from "../../../application/ports/outbound/quota-port";
import type { WebResearchPort } from "../../../application/ports/outbound/web-research-port";
import type {
  WorkspaceToolFactoryContext,
  WorkspaceToolFactoryPort,
} from "../../../application/ports/outbound/workspace-gateway-port";
import { zonedWallClockToUtcMs } from "@repo/core/lib/reminder-presets";
import { AgentDomainError, AgentValidationError } from "../../../domain/errors/agent-errors";
import type { ProposalLifecycleService } from "../../../application/services/proposal-lifecycle-service";
import { evaluateAutoExecutionPolicy, mentions, resolveRequestedTaskTitle, type AutoApprovalHabit } from "../../../domain/policies/auto-approval-policy";
import { getTaskRequestRequirements, getWorkspaceBundleRequirements } from "../../../domain/policies/prompt-policy";
import { bundleTimesMatchRequest, completeExplicitBundleFields, explicitBundleLocalTime, validateWorkspaceBundleScope } from "../../../domain/policies/workspace-bundle-policy";
import { applyHeuristicFallbackSanitization, wrapUntrustedData } from "../../../domain/policies/prompt-guard-policy";
import { classifyProposalRiskTier } from "../../../domain/policies/risk-tier-policy";
import { createTurnEvidence, normalizeEvidenceLabel, type TurnEvidence } from "../../../domain/policies/turn-evidence";
import {
  matchHabitByName,
  suggestUncompletedHabitStatus,
} from "../../../domain/policies/semantic-habit-policy";
import { WorkspaceAcidAdapter } from "./workspace-acid-adapter";
import { prepareWorkspaceBundle } from "./workspace-bundle";
import { readWorkspaceAnalytics } from "./workspace-analytics";
import { readWorkspace } from "./workspace-read";

/**
 * Exhaustive list of registered tool names across Plane 1 (Browser UI SDK) and
 * Plane 2 (Server ACID Workspace). Used by security tests to assert ZERO
 * forbidden tools exist (`deleteAccount`, `deleteProject`,
 * `updateOperationVisibility`, `manageAdminSettings`).
 */
export const REGISTERED_AGENT_TOOL_NAMES = [
  // Plane 1: Client-Executed Browser UI SDK Tools (schema-only; no server execute)
  "ui_snapshot",
  "ui_query",
  "ui_act",
  // Plane 2 Tier 1: Auto-Execute Read Tools
  "getWorkspaceSnapshot",
  "getWorkspaceAnalytics",
  "readWorkspace",
  "getTasks",
  "findWritableTasks",
  "findWritableProjects",
  "findWritableNotes",
  "findWritableHabits",
  "findWritableReminders",
  "findAssignableMembers",
  "resolveLocalTimes",
  "getHabitsForDate",
  "getHabitMonthSummary",
  "semanticSearchWorkspace",
  "getOperationDetails",
  "findOwnedOperations",
  "researchOperationTopic",
  "getHabitAnalyticsRange",
  "readNote",
  "getHabitCircleStatus",
  "listOperationRuns",
  // Plane 2 Tier 2: Mutating Proposal Tools (persist agent_proposals -> UI Card)
  "proposeTaskActions",
  "proposeNoteCreate",
  "proposeNoteUpdate",
  "proposeProjectChange",
  "proposeReminderChange",
  "proposeHabitChange",
  "proposeWorkspaceBundle",
  "proposeHabitCheckIn",
  "proposeHabitMonthRollover",
  "proposeOperationDraft",
  "proposeOperationRevision",
] as const;

export interface WorkspaceToolFactoryDeps {
  readonly workspace: WorkspaceAcidAdapter;
  readonly proposals?: ProposalLifecycleService;
  readonly threadRepo: AgentThreadRepositoryPort;
  readonly searchVectors: SearchVectorsUseCase;
  readonly webResearch: WebResearchPort;
  readonly promptGuard: PromptGuardPort;
  readonly quota: QuotaPort;
  readonly aiRegistry: AiRegistryPort;
}

export class WorkspaceToolFactory implements WorkspaceToolFactoryPort {
  private readonly deps: WorkspaceToolFactoryDeps;

  constructor(deps: WorkspaceToolFactoryDeps) {
    this.deps = deps;
  }

  readWorkspace(input: WorkspaceReadInput, context: Pick<WorkspaceToolFactoryContext,
    "verifiedUserId" | "userTimezone" | "activeProjectId">) {
    return readWorkspace(this.deps.workspace.database, context.verifiedUserId, context.userTimezone, input, context.activeProjectId);
  }

  readAnalytics(input: WorkspaceAnalyticsInput, context: Pick<WorkspaceToolFactoryContext,
    "verifiedUserId" | "userTimezone" | "activeProjectId">) {
    return readWorkspaceAnalytics(this.deps.workspace.database, context.verifiedUserId, context.userTimezone, input, context.activeProjectId);
  }

  createToolsForTurn(ctx: WorkspaceToolFactoryContext): ToolSet {
    // SECURITY INVARIANT: Every server tool closes over immutable `verifiedUserId`.
    // ZERO Zod tool schemas accept `userId`.
    const { verifiedUserId, threadId, userTimezone, abortSignal } = ctx;
    const {
      workspace,
      threadRepo,
      searchVectors,
      webResearch,
      promptGuard,
      quota,
      aiRegistry,
    } = this.deps;

    let proposalInProgress = false;
    /** What this turn has read: gates visuals and widgets, and forces review after outside content. */
    const evidence = ctx.evidence ?? createTurnEvidence();
    let sharedProjectIds: Promise<ReadonlySet<string>> | null = null;
    const getSharedProjectIds = () => sharedProjectIds ??= workspace.listSharedProjects(verifiedUserId)
      .then((rows) => new Set(rows.map(({ id }) => id)));
    /** Deterministic screen for short collaborator text (names, titles); flags the turn when it looks like a directive. */
    const screenCollaboratorText = (text: string, label: string) => {
      const screened = applyHeuristicFallbackSanitization(text, label);
      if (screened.matchedRules.length > 0) {
        evidence.hasUntrustedContent = true;
        return screened.sanitizedXml;
      }
      return wrapUntrustedData(text, label);
    };
    const resolvedTimes = new Set<number>();
    const scopeText = ctx.requestedScopeText ?? ctx.userText ?? "";
    const requirements = getWorkspaceBundleRequirements(scopeText);
    if (requirements.compound && requirements.reminder) {
      const localNow = workspace.getLocalDateInfo(userTimezone, Date.parse(ctx.nowIso));
      const requested = explicitBundleLocalTime(scopeText, localNow.dateKey);
      if (requested) {
        const utcMs = zonedWallClockToUtcMs(requested.date, requested.time, userTimezone);
        const roundTrip = utcMs == null ? null : workspace.getLocalDateInfo(userTimezone, utcMs);
        if (utcMs != null && roundTrip?.dateKey === requested.date && roundTrip.localTime === requested.time) resolvedTimes.add(utcMs);
      }
    }
    const bundleInput = WorkspaceBundleInputSchema;
    const readSharedTitle = (title: string, projectId: string | null) => {
      if (!projectId) return title;
      return screenCollaboratorText(title, "shared-project-title");
    };
    const isRequestedTitle = (title: string, requested: string) =>
      title.normalize("NFKC").toLowerCase() === requested.normalize("NFKC").toLowerCase() &&
      mentions(ctx.userText ?? "", requested);
    const persistProposal = async (
      summary: string,
      payload: ProposalToolOutput["payload"],
      opts?: {
        habits?: readonly AutoApprovalHabit[];
        hasSecretBlockers?: boolean;
        /** Projects affected by the change that the payload does not name (e.g. an edited note's current project). */
        touchedProjectIds?: readonly (string | null | undefined)[];
        /** The change reads or writes a project shared with other members. */
        touchesSharedProject?: boolean;
      },
    ): Promise<ProposalToolOutput> => {
      abortSignal?.throwIfAborted();
      if (proposalInProgress) {
        throw new AgentValidationError("An approval was already prepared. Use the existing approval.");
      }
      // SERVER-ENFORCED RISK TIERS — the client toggle never decides what may auto-apply.
      const tierDecision = classifyProposalRiskTier(payload, {
        sharedProjectIds: await getSharedProjectIds(),
        touchedProjectIds: (opts?.touchedProjectIds ?? []).filter((id): id is string => typeof id === "string" && id.length > 0),
        untrustedContentInTurn: evidence.hasUntrustedContent,
        hasSecretFindings: opts?.hasSecretBlockers,
      });
      if (tierDecision.tier === "C") {
        throw new AgentValidationError(tierDecision.reason ?? "That change has to be made by you directly in Folio.");
      }
      const tier: { tier: "A" | "B"; reason?: string } = tierDecision.tier === "A" && opts?.touchesSharedProject
        ? { tier: "B", reason: "This changes a shared project, so please review before applying." }
        : { tier: tierDecision.tier, reason: tierDecision.reason };
      proposalInProgress = true;
      const saved = await threadRepo.createProposal({
        threadId,
        userId: verifiedUserId,
        summary,
        payload,
      }).catch((error: unknown) => {
        proposalInProgress = false;
        throw error;
      });
      const output: ProposalToolOutput = {
        proposalId: saved.id,
        threadId: saved.threadId,
        proposalType: saved.proposalType,
        summary: saved.summary,
        status: saved.status,
        expiresAtMs: saved.expiresAt,
        payload,
        riskTier: tier.tier,
      };
      if (tier.tier === "B") {
        // Tier B: ALWAYS reviewed, even in Auto Mode.
        return { ...output, reviewReason: tier.reason ?? "Please review before applying." };
      }
      if (ctx.approvalMode !== "auto" || !this.deps.proposals) return output;
      const decision = evaluateAutoExecutionPolicy({
        text: scopeText,
        payload,
        today: workspace.getLocalDateInfo(userTimezone).dateKey,
        actorId: verifiedUserId,
        activeProjectId: ctx.activeProjectId,
        activeEntityId: ctx.activeEntityId,
        habits: opts?.habits,
        hasSecretBlockers: opts?.hasSecretBlockers,
      });
      if (!decision.allow) {
        return { ...output, reviewReason: decision.reason ?? "Review the proposed changes before applying them." };
      }
      if (abortSignal?.aborted) return output;

      try {
        const execution = await this.deps.proposals.executeProposal({
          userId: verifiedUserId,
          timezone: userTimezone,
          proposalId: saved.id,
          automaticallyApply: true,
        });
        return { ...output, status: "executed", execution };
      } catch (error) {
        const reason = error instanceof AgentDomainError
          ? error.message
          : "Auto apply could not complete these changes. Review the proposal to continue.";
        return { ...output, reviewReason: reason };
      }
    };

    const tools: ToolSet = {
      // ───────────────────────────────────────────────────────────────
      // PLANE 1: Browser UI SDK Tools (Schema-Only — Client-Executed)
      // ───────────────────────────────────────────────────────────────
      ui_snapshot: tool({
        description:
          "Read the live sanitized snapshot of UI SDK controls currently mounted on the user's screen (excludes data-agent-hidden and redacts data-agent-secret as '[redacted]').",
        inputSchema: uiSnapshotInputSchema,
      }),

      ui_query: tool({
        description:
          "Query mounted UI SDK controls or their options (tabs, selects, inputs, buttons) without changing page state.",
        inputSchema: uiQueryInputSchema,
      }),

      ui_act: tool({
        description:
          "Execute safe UI steps on mounted UI SDK controls (switch tabs/months/filters or stage draft edits in Operation Builder). Controls marked data-agent-confirm require user approval. NEVER use ui_act to persist database records — use propose* tools instead.",
        inputSchema: uiActInputSchema,
      }),

      // ───────────────────────────────────────────────────────────────
      // PLANE 2 TIER 1: Closure-Bound Auto-Execute Read Tools
      // ───────────────────────────────────────────────────────────────
      getWorkspaceAnalytics: tool({
        description: "Return a verified interactive chart of task status, recent task completions, task priorities, tasks by project, reminder status, habit check-ins, daily habit trends, or a quick workspace overview.",
        inputSchema: WorkspaceAnalyticsInputSchema,
        execute: async (query) => {
          return this.readAnalytics(query, ctx);
        },
      }),

      getHabitAnalyticsRange: tool({
        description: "Exact habit consistency over any date range: this_month, last_month, last_90_days, year_to_date ('this year' / 'across the year'), last_year, all_time, or custom startDate/endDate. Counts EVERY habit row (archived monthly copies included, no row cap), merges duplicate titles into one series, and returns completed/missed/skipped days, scheduled elapsed days, completion %, current and best streaks, monthly trend, best/worst habit and best/worst month. Use it for any habit question beyond a single day: best, worst, most/least consistent, streaks, trends, yearly reviews, comparisons. The user automatically sees a ranked list and monthly chart from this result.",
        inputSchema: HabitAnalyticsRangeInputSchema,
        execute: async (input): Promise<HabitAnalyticsRangeResult> => {
          const result = await workspace.habitService.getRangeAnalytics(verifiedUserId, userTimezone, input);
          for (const series of result.series) {
            if (series.completionRatePct !== null) evidence.verifiedHabitRates.set(normalizeEvidenceLabel(series.title), series.completionRatePct);
          }
          return {
            kind: "habit.analytics_range",
            timezone: userTimezone,
            ...result,
            series: result.series.map((series) => ({
              ...series,
              memberHabitIds: series.memberHabitIds.slice(0, 60),
              memberTitles: series.memberTitles.slice(0, 60),
              monthly: [...series.monthly],
            })),
            monthlyTrend: [...result.monthlyTrend],
          } as HabitAnalyticsRangeResult;
        },
        toModelOutput: ({ output }) => ({ type: "text", value: summarizeHabitRangeForModel(output) }),
      }),

      readNote: tool({
        description: "Read the full content of one note the user can open (personal notes or notes in their projects). Use a note ID from findWritableNotes or workspace search.",
        inputSchema: z.object({ noteId: z.string().trim().min(1).max(128) }),
        execute: async ({ noteId }) => {
          const note = await workspace.getReadableNote(verifiedUserId, noteId);
          const shared = note.projectId !== null && (await getSharedProjectIds()).has(note.projectId);
          const collaboratorText = note.userId !== verifiedUserId || shared;
          let content = note.content;
          if (collaboratorText) {
            evidence.hasUntrustedContent = true;
            const verdict = await promptGuard.screenUntrustedText(note.content, `note:${note.id}`, abortSignal);
            if (verdict.quarantined) {
              evidence.hasUntrustedContent = true;
              return { noteId: note.id, quarantined: true, warning: "This shared note contained suspicious instructions and was withheld." };
            }
            content = verdict.status === "fallback_sanitized" ? verdict.safeContent : wrapUntrustedData(note.content, `note:${note.id}`);
          }
          return {
            noteId: note.id,
            title: collaboratorText ? screenCollaboratorText(note.title, `note-title:${note.id}`) : note.title,
            content: content.slice(0, 20_000),
            truncated: note.content.length > 20_000,
            tags: parseTags(note.tagsJson),
            isPinned: note.isPinned,
            projectId: note.projectId,
            projectName: note.projectName ? readSharedTitle(note.projectName, shared ? note.projectId : null) : null,
            updatedAtUtcMs: note.updatedAt,
          };
        },
      }),

      getHabitCircleStatus: tool({
        description: "The user's Habit Circle status: pending support requests, people they support and whether each review window is open now, and who reviews their habits. Never includes other people's habit details.",
        inputSchema: z.object({}),
        execute: async () => {
          const status = await workspace.getHabitCircleStatus(verifiedUserId);
          return {
            timezone: userTimezone,
            incomingRequests: status.incomingRequests.map((request) => ({
              ...request, fromName: screenCollaboratorText(request.fromName, "circle-member"),
            })),
            outgoingRequestCount: status.outgoingRequestCount,
            openWindowsYouCanReview: status.openWindowsYouCanReview,
            peopleYouSupport: status.peopleYouSupport.map((item) => ({
              ...item, personName: screenCollaboratorText(item.personName, "circle-member"),
            })),
            yourReviewers: status.yourReviewers.map((item) => ({
              ...item, reviewerName: screenCollaboratorText(item.reviewerName, "circle-member"),
            })),
          };
        },
      }),

      listOperationRuns: tool({
        description: "List the user's Operation runs (in progress by default) with step progress and links to resume them.",
        inputSchema: z.object({
          status: z.enum(["in_progress", "completed", "abandoned", "all"]).default("in_progress"),
          limit: z.number().int().min(1).max(50).default(20),
        }),
        execute: async ({ status, limit }) => {
          const runs = await workspace.listOperationRuns(verifiedUserId, status, limit);
          return {
            status,
            count: runs.length,
            runs: runs.map((run) => ({
              runId: run.runId,
              operationId: run.operationId,
              title: run.operationOwnerId === verifiedUserId ? run.title : screenCollaboratorText(run.title, "operation-run-title"),
              status: run.status,
              doneSteps: Number(run.doneSteps),
              totalSteps: Number(run.totalSteps),
              startedAtUtcMs: run.startedAt,
              completedAtUtcMs: run.completedAt,
              href: `/app/operations/runs/${run.runId}`,
            })),
          };
        },
      }),

      readWorkspace: tool({
        description: "Get exact counts or bounded lists of accessible projects, tasks, notes, your reminders, habits, and operations. Use list for names and relationships, by_project for totals per project, by_target for task vs note reminders, flow for relationships. Use from/through for local task due dates or reminder dates. Counts are independent of paging. Task counts include open and completed tasks by default, reminders default to active. Use an explicit status if requested.",
        inputSchema: WorkspaceReadInputSchema,
        execute: async (query) => {
          return this.readWorkspace(query, ctx);
        },
        toModelOutput: ({ output }) => {
          const sampleLimit = Math.max(2, Math.floor(12 / output.sections.length));
          return { type: "text", value: wrapUntrustedData(JSON.stringify({
            scope: output.scopeLabel, timezone: output.timezone,
            sections: output.sections.map(({ entity, total, rows, groups, hasMore }) => ({
              entity, total, hasMore,
              rows: rows.slice(0, sampleLimit).map(({ title, project, status, target, at, reminderCount }) => ({
                title: title.slice(0, 160), project, status, target, at, reminderCount,
              })),
              groups: groups.slice(0, sampleLimit).map(({ label, count }) => ({ label, count })),
            })),
          }), "workspace-read") };
        },
      }),

      getWorkspaceSnapshot: tool({
        description:
          "Get an overview of the signed-in user's workspace: sidebar counts, active projects, today tasks count, inbox count, and today's habit check-in progress.",
        inputSchema: z.object({}),
        execute: async () => {
          const [sidebar, todayStrip] = await Promise.all([
            workspace.workspaceRepo.getSidebarSummary(
              verifiedUserId,
              userTimezone
            ),
            workspace.habitService.getTodayHabitsStrip(
              verifiedUserId,
              userTimezone
            ),
          ]);
          const local = workspace.getLocalDateInfo(userTimezone);
          return {
            nowLocalDate: local.dateKey,
            nowLocalTime: local.localTime,
            timezone: userTimezone,
            inboxCount: sidebar.inboxCount,
            todayTasksCount: sidebar.todayCount,
            upcomingCount: sidebar.upcomingCount,
            remindersCount: sidebar.remindersCount,
            notesCount: sidebar.notesCount,
            projects: sidebar.projects.map((p) => ({
              id: p.id,
              name: readSharedTitle(p.name, p.memberCount > 1 || p.role !== "owner" ? p.id : null),
              role: p.role,
              memberCount: p.memberCount,
            })),
            todayHabits: {
              total: todayStrip.items.length,
              loggedCount: todayStrip.items.filter((i) => i.log !== null)
                .length,
              doneCount: todayStrip.items.filter(
                (i) => i.log?.status === "done"
              ).length,
            },
          };
        },
      }),

      findWritableProjects: tool({
        description: "Resolve a named project before proposing project writes. Returns editable project IDs and names only.",
        inputSchema: z.object({ name: z.string().trim().min(1).max(120).optional() }),
        execute: async ({ name }) => {
          const result = await workspace.findWritableProjects(verifiedUserId, name);
          return { ...result, projects: result.projects.map(({ id, name: projectName, hasOtherMembers }) => ({
            id,
            name: readSharedTitle(projectName, hasOtherMembers ? id : null),
          })) };
        },
      }),

      findWritableNotes: tool({
        description: "Find editable notes by title. Returns matching IDs and optional project IDs.",
        inputSchema: z.object({ title: z.string().trim().min(1).max(160).optional() }),
        execute: async ({ title }) => {
          const matches = await workspace.findWritableNotes(verifiedUserId, title);
          const exact = title ? matches.filter((entry) => isRequestedTitle(entry.title, title)) : [];
          return title && exact.length
            ? exact.map((entry) => ({ ...entry, title }))
            : matches.map((entry) => ({ ...entry, title: readSharedTitle(entry.title, entry.projectId) }));
        },
      }),

      findWritableHabits: tool({
        description: "Find the user's habits by title (active by default, or set includeArchived to search archived habits). Returns habit IDs, titles, cadences, preferred times, categories, and linkedProjectId.",
        inputSchema: z.object({
          title: z.string().trim().min(1).max(160).optional(),
          includeArchived: z.boolean().default(false),
        }),
        execute: async ({ title, includeArchived }) => {
          return workspace.findWritableHabits(verifiedUserId, title, includeArchived);
        },
      }),

      findWritableReminders: tool({
        description: "Find the user's active reminders (scheduled, pending_far, or snoozed) optionally filtered by task or note title. Returns reminderId, targetType, targetId, targetTitle, remindAtUtcMs, status, and version.",
        inputSchema: z.object({
          query: z.string().trim().min(1).max(160).optional(),
        }),
        execute: async ({ query }) => {
          return workspace.findWritableReminders(verifiedUserId, query);
        },
      }),

      findWritableTasks: tool({
        description: "Find existing editable tasks by title, across personal and writable shared projects. Optionally narrow by a verified project ID. Ask if multiple matches remain.",
        inputSchema: z.object({
          title: z.string().trim().min(1).max(300),
          projectId: z.string().min(1).max(128).optional(),
        }),
        execute: async ({ title, projectId }) => {
          const result = await workspace.findWritableTasks(verifiedUserId, title, projectId);
          const exact = result.tasks.filter((entry) => isRequestedTitle(entry.title, title));
          if (exact.length === 1 && !result.more) {
            const entry = exact[0]!;
            return { more: false, tasks: [{ ...entry, title,
              projectName: mentions(ctx.userText ?? "", entry.projectName) ? entry.projectName : null,
            }] };
          }
          return { ...result, tasks: result.tasks.map((entry) => ({
            ...entry,
            title: readSharedTitle(entry.title, entry.projectId),
            projectName: entry.projectName && readSharedTitle(entry.projectName, entry.projectId),
          })) };
        },
      }),

      findAssignableMembers: tool({
        description: "Resolve an assignee within an editable project. For 'myself', use selfOnly. For other people, search their name and ask if ambiguous.",
        inputSchema: z.object({
          projectId: z.string().min(1).max(128),
          name: z.string().trim().min(1).max(160).optional(),
          selfOnly: z.boolean().default(false),
        }),
        execute: async ({ projectId, name, selfOnly }) => {
          if (!selfOnly) {
            const result = await workspace.findAssignableMembers(verifiedUserId, projectId, name);
            return { ...result, members: result.members.map((member) => ({
              ...member,
              name: readSharedTitle(member.name, member.id === verifiedUserId ? null : projectId),
            })) };
          }
          const member = await workspace.getAssignableMember(verifiedUserId, projectId, verifiedUserId);
          return { members: [{ id: verifiedUserId, name: member.name }], more: false };
        },
      }),

      resolveLocalTimes: tool({
        description: "Convert intended user-local dates and times to UTC milliseconds before proposing due times or reminders. With no entries, returns the current local date and time.",
        inputSchema: z.object({
          times: z.array(z.object({
            date: z.iso.date(),
            time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          })).max(10).default([]),
        }),
        execute: async ({ times }) => {
          const result = times.map(({ date, time }) => {
            const utcMs = zonedWallClockToUtcMs(date, time, userTimezone);
            const roundTrip = utcMs === null ? null : workspace.getLocalDateInfo(userTimezone, utcMs);
            if (roundTrip?.dateKey !== date || roundTrip.localTime !== time) {
              throw new AgentValidationError("That local time does not exist. Ask the user to choose another time.");
            }
            return { date, time, utcMs };
          });
          for (const { utcMs } of result) {
            if (utcMs !== null) resolvedTimes.add(utcMs);
          }
          return { timezone: userTimezone, now: workspace.getLocalDateInfo(userTimezone), times: result };
        },
      }),

      getTasks: tool({
        description:
          "List the signed-in user's tasks. Views: 'all' = every open task (use it for \"all my tasks\" and bulk changes), 'inbox' = personal tasks without a project, 'today' = due today or overdue, 'upcoming' = due later.",
        inputSchema: z.object({
          view: z.enum(["all", "today", "inbox", "upcoming"]).default("today"),
          includeCompleted: z.boolean().default(false),
        }),
        execute: async ({ view, includeCompleted }) => {
          const listView = (name: "today" | "inbox" | "upcoming") =>
            name === "inbox"
              ? workspace.taskRepo.listInboxWithReminders(verifiedUserId)
              : name === "upcoming"
                ? workspace.taskRepo.listUpcomingWithReminders(verifiedUserId, userTimezone)
                : workspace.taskRepo.listTodayWithReminders(verifiedUserId, userTimezone);
          const result = view === "all"
            ? await Promise.all([listView("inbox"), listView("today"), listView("upcoming")]).then((lists) => {
                const seen = new Set<string>();
                const items = lists.flatMap((list) => list.items).filter((item) => !seen.has(item.task.id) && seen.add(item.task.id));
                return { ...lists[0]!, items };
              })
            : await listView(view);

          const filtered = includeCompleted
            ? result.items
            : result.items.filter((i) => i.task.status !== "done");

          return {
            view,
            timezone: userTimezone,
            count: filtered.length,
            ...(filtered.length > 80 ? { note: `Showing the first 80 of ${filtered.length} tasks.` } : {}),
            tasks: filtered.slice(0, view === "all" ? 80 : 40).map((item) => ({
              id: item.task.id,
              title: readSharedTitle(item.task.title, item.task.projectId),
              status: item.task.status,
              priority: item.task.priority,
              projectId: item.task.projectId,
              projectName: item.projectName && readSharedTitle(item.projectName, item.task.projectId),
              dueAtUtcMs: item.task.dueAt,
              nextReminderUtcMs: item.reminders[0]?.remindAt ?? null,
            })),
          };
        },
      }),

      getHabitsForDate: tool({
        description:
          "Inspect the user's habits for a given YYYY-MM-DD date (defaults to today): returns habit IDs, titles, descriptions, cadences, preferred times, current log status/micro-notes, local clock time, and evening-cutoff guidance.",
        inputSchema: z.object({
          dateKey: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        }),
        execute: async ({ dateKey }) => {
          const local = workspace.getLocalDateInfo(userTimezone);
          const targetDateKey = dateKey ?? local.dateKey;
          const targetYearMonth = targetDateKey.slice(0, 7);
          const monthWorkspace = await workspace.habitService.getMonthWorkspace(
            verifiedUserId,
            userTimezone,
            { yearMonth: targetYearMonth }
          );

          return {
            dateKey: targetDateKey,
            todayDateKey: local.dateKey,
            nowLocalTime: local.localTime,
            nowLocalHour: local.localHour,
            timezone: userTimezone,
            isMonthLocked: monthWorkspace.monthLock.isLocked,
            habits: monthWorkspace.habits.map((h) => {
              const log =
                monthWorkspace.logsByKey[`${h.id}::${targetDateKey}`] ?? null;
              const uncompletedHint = suggestUncompletedHabitStatus({
                dateKey: targetDateKey,
                todayDateKey: local.dateKey,
                nowLocalHour: local.localHour,
                preferredTime: h.preferredTime,
              });
              return {
                habitId: h.id,
                title: h.title,
                description: h.description,
                cadenceType: h.cadenceType,
                scheduledDays: parseScheduledDaysJson(h.scheduledDaysJson),
                preferredTime: h.preferredTime,
                currentStatus: log?.status ?? null,
                currentNote: log?.note ?? null,
                currentMissReason: log?.missReason ?? null,
                uncompletedDefaultSuggestion: uncompletedHint,
              };
            }),
          };
        },
      }),

      getHabitMonthSummary: tool({
        description:
          "Read a month's habit roster, completion analytics, and previous-month roster source (essential before proposing a monthly habit rollover).",
        inputSchema: z.object({
          yearMonth: z
            .string()
            .regex(/^\d{4}-\d{2}$/)
            .optional(),
        }),
        execute: async ({ yearMonth }) => {
          const local = workspace.getLocalDateInfo(userTimezone);
          const targetMonth = yearMonth ?? local.dateKey.slice(0, 7);
          const prevMonth = shiftYearMonth(targetMonth, -1);

          const [targetWs, prevWs] = await Promise.all([
            workspace.habitService.getMonthWorkspace(
              verifiedUserId,
              userTimezone,
              { yearMonth: targetMonth }
            ),
            workspace.habitService.getMonthWorkspace(
              verifiedUserId,
              userTimezone,
              { yearMonth: prevMonth }
            ),
          ]);

          return {
            targetYearMonth: targetMonth,
            isTargetEmpty: targetWs.habits.length === 0,
            isTargetLocked: targetWs.monthLock.isLocked,
            targetHabits: targetWs.habits.map((h) => ({
              habitId: h.id,
              title: h.title,
              cadenceType: h.cadenceType,
              completionRate:
                targetWs.analytics.byHabitId[h.id]?.completionRate ?? null,
              currentStreak:
                targetWs.analytics.byHabitId[h.id]?.currentStreak ?? 0,
            })),
            previousYearMonth: prevMonth,
            previousMonthHabits: prevWs.habits.map((h) => ({
              habitId: h.id,
              title: h.title,
              cadenceType: h.cadenceType,
              description: h.description,
              preferredTime: h.preferredTime,
              completionRate:
                prevWs.analytics.byHabitId[h.id]?.completionRate ?? null,
            })),
            allOwnedHabits: targetWs.allHabits.map((h) => ({
              habitId: h.id,
              title: h.title,
              cadenceType: h.cadenceType,
              isArchived: h.isArchived,
            })),
          };
        },
      }),

      semanticSearchWorkspace: tool({
        description:
          "Semantic vector search across the signed-in user's own notes, operations, and tasks using local 384-dim embeddings.",
        inputSchema: z.object({
          query: z.string().trim().min(2).max(400),
          entityTypes: z
            .array(z.enum(["note", "operation", "task"]))
            .max(3)
            .optional(),
          limit: z.number().int().min(1).max(15).default(6),
        }),
        execute: async ({ query, entityTypes, limit }) => {
          const hits = await searchVectors.execute(verifiedUserId, {
            query,
            entityTypes,
            limit,
          });
          return {
            query,
            count: hits.length,
            hits: hits.map((h) => ({
              entityType: h.entityType,
              entityId: h.entityId,
              similarity: Number(h.similarity.toFixed(3)),
              snippet: wrapUntrustedData(h.snippet, "workspace-search"),
            })),
          };
        },
      }),

      findOwnedOperations: tool({
        description: "Resolve the exact ID of an Operation owned by the current user from its title.",
        inputSchema: z.object({ title: z.string().trim().min(1).max(160).optional() }),
        execute: async ({ title }) => {
          const operations = await workspace.findOwnedOperations(verifiedUserId, title);
          return operations.map((operation) => ({ ...operation,
            title: wrapUntrustedData(operation.title, "operation-title"),
          }));
        },
      }),

      getOperationDetails: tool({
        description:
          "Read the authorized Operation blueprint. Shared, imported, and collaborator-authored content is screened and wrapped in <untrusted_data>.",
        inputSchema: z.object({
          operationId: z.string().trim().min(1).max(128),
        }),
        execute: async ({ operationId }) => {
          const detail = await workspace.operationService.getOperationDetail(
            verifiedUserId,
            operationId
          );

          const isUntrustedOperation = detail.operation.ownerId !== verifiedUserId ||
            detail.currentVersion.createdById !== verifiedUserId ||
            !await workspace.canReviseOperationInPlace(verifiedUserId, detail.operation) ||
            await workspace.hasUntrustedOperationHistory(detail.operation);
          const rawSummary = detail.operation.summary;
          if (isUntrustedOperation) {
            evidence.hasUntrustedContent = true;
            const combinedText = JSON.stringify({
              title: detail.operation.title, summary: rawSummary, steps: detail.currentVersion.steps,
              variables: detail.currentVersion.variables.map((v) => ({
                ...v, defaultValue: v.type === "secret" ? undefined : v.defaultValue,
              })),
            });
            const verdict = await promptGuard.screenUntrustedText(
              combinedText,
              `operation:${detail.operation.id}`,
              abortSignal
            );
            if (verdict.quarantined) {
              evidence.hasUntrustedContent = true;
              return {
                operationId: detail.operation.id,
                quarantined: true,
                warning:
                  "This Operation contained suspicious instructions and was withheld.",
              };
            }
            if (verdict.matchedRules?.length) evidence.hasUntrustedContent = true;
            if (verdict.status === "fallback_sanitized") {
              return { operationId: detail.operation.id, sanitizedContent: verdict.safeContent };
            }
          }

          const wrapIfForeign = (text: string) =>
            isUntrustedOperation
              ? wrapUntrustedData(text, `operation:${detail.operation.id}`)
              : text;

          return {
            operationId: detail.operation.id,
            title: wrapIfForeign(detail.operation.title),
            summary: wrapIfForeign(rawSummary),
            domain: detail.operation.domain,
            difficulty: detail.operation.difficulty,
            visibility: detail.operation.visibility,
            accessRole: detail.access.role,
            editVersion: detail.operation.editVersion,
            variables: detail.currentVersion.variables.map((v) => ({
              key: v.key,
              label: wrapIfForeign(v.label),
              type: v.type,
              required: v.required,
              defaultValue: v.type === "secret" ? "[redacted]" :
                typeof v.defaultValue === "string" ? wrapIfForeign(v.defaultValue) : v.defaultValue,
            })),
            steps: detail.currentVersion.steps.map((s, idx) => ({
              index: idx + 1,
              key: s.key,
              title: wrapIfForeign(s.title),
              type: s.type,
              bodyMarkdown: wrapIfForeign(s.bodyMarkdown),
              codeBlock: s.codeBlock ? {
                language: wrapIfForeign(s.codeBlock.language), content: wrapIfForeign(s.codeBlock.content),
              } : null,
              timerSeconds: s.timerSeconds ?? null,
              verificationCue: s.verificationCue
                ? wrapIfForeign(s.verificationCue)
                : null,
              rollbackHint: s.rollbackHint
                ? wrapIfForeign(s.rollbackHint)
                : null,
              branchHint: s.branchHint ? wrapIfForeign(s.branchHint) : null,
            })),
          };
        },
      }),

      researchOperationTopic: tool({
        description:
          "Search the web privately via SearXNG (SSRF-hardened & Prompt-Guarded) to gather trustworthy references before drafting a structured Operation blueprint. Metered against dailyResearchRuns.",
        inputSchema: z.object({
          query: z.string().trim().min(3).max(200),
          maxSources: z.number().int().min(1).max(3).default(3),
        }),
        execute: async ({ query, maxSources }) => {
          const snapshot = await aiRegistry.getSnapshot();
          try {
            await quota.consumeOrThrow({
              userId: verifiedUserId,
              bucket: "research_run",
              limit: snapshot.quotaPolicy.dailyResearchRuns,
            });
          } catch {
            return {
              quotaExceeded: true,
              message: `Daily web research limit reached (${snapshot.quotaPolicy.dailyResearchRuns}/day). You can still draft an Operation from your own instructions or notes.`,
            };
          }

          const research = await webResearch.researchQuery(query, {
            maxResults: maxSources,
            abortSignal,
          });
          if (research.quarantinedCount > 0) {
            evidence.hasUntrustedContent = true;
          }
          if (research.documents.some((document) => !document.quarantined)) {
            evidence.hasUntrustedContent = true;
          }

          return {
            query: research.query,
            quarantinedSourcesCount: research.quarantinedCount,
            citations: research.documents
              .filter((d) => !d.quarantined)
              .map((d) => ({
                title: wrapUntrustedData(d.title, "web-source-title"),
                url: d.finalUrl,
              })),
            sources: research.documents
              .filter((d) => !d.quarantined)
              .map((d) => ({
                title: wrapUntrustedData(d.title, "web-source-title"),
                url: d.finalUrl,
                excerpt: wrapUntrustedData(d.safeExcerpt, "web-source-excerpt"),
              })),
          };
        },
      }),

      // ───────────────────────────────────────────────────────────────
      // PLANE 2 TIER 2: Mutating Proposal Tools (Persist -> UI Card)
      // ───────────────────────────────────────────────────────────────
      proposeTaskActions: tool({
        description:
          "Prepare one approval for all requested task changes. A title is sufficient to create a personal task. Omit all optional fields that the user did not request. Put requested assignment, times and related note on the same create item. Use UTC epoch milliseconds for due and reminder times. Never split those details across tools or call proposeNoteCreate for a note belonging to the same request.",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          actions: TaskActionsProposalSchema.shape.actions,
        }),
        execute: async ({ summary, actions }) => {
          const requirements = getTaskRequestRequirements(ctx.userText ?? "");
          const candidates = actions.map((action) =>
            action.kind === "create" && requirements.self && action.projectId && !action.assigneeId
              ? { ...action, assigneeId: verifiedUserId }
              : action);
          if (Object.values(requirements).some(Boolean) && !candidates.some((action) =>
            action.kind === "create" && action.selected !== false &&
            (!requirements.note || action.note) &&
            (!requirements.assign || action.assigneeId) &&
            (!requirements.self || action.assigneeId === verifiedUserId) &&
            (!requirements.project || action.projectId) &&
            (!requirements.due || action.dueAtUtcMs) &&
            (!requirements.noteReminder || action.note?.remindAtUtcMs) &&
            (!requirements.taskReminder || action.remindAtUtcMs) &&
            (!requirements.reminder || action.remindAtUtcMs || action.note?.remindAtUtcMs),
          )) {
            const needed = [
              requirements.project && "projectId",
              requirements.assign && "assigneeId",
              requirements.note && "nested note",
              requirements.due && "dueAtUtcMs",
              requirements.noteReminder && "note reminder",
              requirements.taskReminder && "task reminder",
              requirements.reminder && !requirements.noteReminder && !requirements.taskReminder && "task or note reminder",
            ].filter(Boolean).join(", ");
            throw new AgentValidationError(`The grouped task is missing requested details: ${needed}. Resolve and include them on the same new task, or ask the user about the missing details.`);
          }
          for (const action of candidates) {
            if (action.kind !== "create" && !action.taskId) {
              throw new AgentValidationError("Choose an existing task for this action.");
            }
            if (action.kind === "reschedule" && action.dueAtUtcMs === undefined ||
                action.kind === "attach_reminder" && action.remindAtUtcMs == null) {
              throw new AgentValidationError("Provide the new time for the task action.");
            }
            if ([action.remindAtUtcMs, action.note?.remindAtUtcMs].some((value) => value != null && value < Date.now())) {
              throw new AgentValidationError("Reminder time must be in the future.");
            }
          }
          const verified = await Promise.all(candidates.map(async (action) => {
            const task = action.kind === "create" || !action.taskId
              ? null
              : await workspace.getTaskForProposal(verifiedUserId, action.taskId);
            const targetProjectId = task
              ? (action.projectId !== undefined ? action.projectId : task.projectId)
              : action.projectId;
            const project = targetProjectId
              ? await workspace.assertCanWriteProject(verifiedUserId, targetProjectId)
              : null;
            const resolvedAssigneeId = action.assigneeId === "self" ? verifiedUserId : action.assigneeId;
            if (resolvedAssigneeId && !project) {
              throw new AgentValidationError("Choose a project before assigning a task.");
            }
            const assignee = resolvedAssigneeId && project
              ? await workspace.getAssignableMember(verifiedUserId, project.id, resolvedAssigneeId)
              : null;
            return {
              ...action,
              assigneeId: resolvedAssigneeId,
              title: action.kind === "create" ? resolveRequestedTaskTitle(ctx.userText ?? "", action.title) :
                action.kind === "update" ? action.title : (task?.title ?? action.title),
              taskTitle: task?.title,
              expectedUpdatedAt: task?.updatedAt,
              projectId: task ? (action.projectId !== undefined ? (project?.id ?? null) : task.projectId) : (project?.id ?? null),
              projectName: project?.name ?? null,
              assigneeName: assignee?.name ?? null,
              timezone: userTimezone,
            };
          }));
          return persistProposal(summary, {
            proposalType: "task.actions",
            timezone: userTimezone,
            actions: verified,
          });
        },
      }),

      proposeNoteCreate: tool({
        description:
          "Create a reviewable approval card to save a new Markdown Note (with tags, optional project, and optional timed reminder).",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          title: z.string().trim().min(1).max(300),
          content: z.string().max(50_000).default(""),
          tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
          projectId: z.string().min(1).nullable().optional(),
          remindAtUtcMs: z.number().int().positive().nullable().optional(),
        }),
        execute: async ({
          summary,
          title,
          content,
          tags,
          projectId,
          remindAtUtcMs,
        }) => {
          let projectName: string | null = null;
          if (projectId) {
            const proj = await workspace.assertCanWriteProject(
              verifiedUserId,
              projectId
            );
            projectName = proj.name;
          }
          const payload = CreateNoteProposalSchema.parse({
            proposalType: "note.create",
            title,
            content,
            tags,
            projectId: projectId ?? null,
            projectName,
            remindAtUtcMs: remindAtUtcMs ?? null,
            timezone: userTimezone,
          });
          return persistProposal(summary, payload);
        },
      }),

      proposeNoteUpdate: tool({
        description: "Propose a rename, edit, tag update, pin/unpin (isPinned), or project move for an existing note. For additions use append and preserve the current content.",
        inputSchema: UpdateNoteProposalSchema.pick({ noteId: true, title: true, append: true, content: true, tags: true, projectId: true, isPinned: true })
          .extend({ summary: z.string().trim().min(1).max(240) }),
        execute: async ({ summary, noteId, title, append, content, tags, projectId, isPinned }) => {
          if (append !== undefined && content !== undefined) {
            throw new AgentValidationError("Choose to append or replace the note content.");
          }
          const note = await workspace.getWritableNote(verifiedUserId, noteId);
          if (note.projectId) {
            await workspace.assertCanWriteProject(verifiedUserId, note.projectId);
          }
          let projectName: string | null | undefined = undefined;
          if (projectId !== undefined) {
            if (projectId) {
              const proj = await workspace.assertCanWriteProject(verifiedUserId, projectId);
              projectName = proj.name;
            } else {
              projectName = null;
            }
          }
          const nextTitle = title === note.title ? undefined : title;
          const nextContent = content === note.content ? undefined : content;
          const nextProjectId = projectId === note.projectId ? undefined : projectId;
          const nextPinned = isPinned === undefined || isPinned === note.isPinned ? undefined : isPinned;
          if (nextTitle === undefined && append === undefined && nextContent === undefined && tags === undefined &&
            nextProjectId === undefined && nextPinned === undefined) {
            if (isPinned !== undefined) {
              throw new AgentValidationError(`The note is already ${isPinned ? "pinned" : "unpinned"}. Tell the user nothing needed to change.`);
            }
            throw new AgentValidationError("Specify what should change in the note.");
          }
          return persistProposal(summary, {
            proposalType: "note.update", noteId, noteTitle: note.title, expectedUpdatedAt: note.updatedAt,
            title: nextTitle, append, content: nextContent, tags,
            projectId: nextProjectId,
            ...(nextProjectId !== undefined ? { projectName } : {}),
            ...(nextPinned !== undefined ? { isPinned: nextPinned } : {}),
          }, { touchedProjectIds: [note.projectId] });
        },
      }),

      proposeReminderChange: tool({
        description: "Schedule a reminder on an existing task or note, reschedule an existing reminder to a new future time, snooze it by a number of minutes from now, or cancel an existing reminder. Resolve local times with resolveLocalTimes and find existing reminders with findWritableReminders.",
        inputSchema: z.discriminatedUnion("action", [
          z.object({
            action: z.literal("schedule"),
            summary: z.string().trim().min(1).max(240),
            targetType: z.enum(["task", "note"]),
            targetId: z.string().min(1).max(128),
            remindAtUtcMs: z.number().int().positive(),
          }),
          z.object({
            action: z.literal("reschedule"),
            summary: z.string().trim().min(1).max(240),
            reminderId: z.string().min(1).max(128),
            remindAtUtcMs: z.number().int().positive(),
          }),
          z.object({
            action: z.literal("cancel"),
            summary: z.string().trim().min(1).max(240),
            reminderId: z.string().min(1).max(128),
          }),
          z.object({
            action: z.literal("snooze"),
            summary: z.string().trim().min(1).max(240),
            reminderId: z.string().min(1).max(128),
            minutes: z.number().int().min(1).max(7 * 24 * 60),
          }),
        ]),
        execute: async (input) => {
          if (input.action === "schedule") {
            if (input.remindAtUtcMs <= Date.now()) {
              throw new AgentValidationError("Reminder time must be in the future.");
            }
            const target = input.targetType === "task"
              ? await workspace.getTaskForProposal(verifiedUserId, input.targetId)
              : await workspace.getWritableNote(verifiedUserId, input.targetId);
            return persistProposal(input.summary, {
              proposalType: "reminder.schedule",
              targetType: input.targetType,
              targetId: target.id,
              targetTitle: target.title,
              remindAtUtcMs: input.remindAtUtcMs,
              timezone: userTimezone,
            });
          }
          const { reminder, targetType, targetTitle } = await workspace.getOwnedReminder(verifiedUserId, input.reminderId);
          if (input.action === "reschedule" || input.action === "snooze") {
            const remindAtUtcMs = input.action === "snooze"
              ? Math.ceil((Date.now() + input.minutes * 60_000) / 60_000) * 60_000
              : input.remindAtUtcMs;
            if (remindAtUtcMs <= Date.now()) {
              throw new AgentValidationError("Reminder time must be in the future.");
            }
            return persistProposal(input.summary, {
              proposalType: "reminder.reschedule",
              reminderId: reminder.id,
              expectedVersion: reminder.version,
              targetType,
              targetTitle,
              remindAtUtcMs,
              timezone: userTimezone,
            });
          }
          return persistProposal(input.summary, {
            proposalType: "reminder.cancel",
            reminderId: reminder.id,
            expectedVersion: reminder.version,
            targetType,
            targetTitle,
            previousRemindAtUtcMs: reminder.remindAt,
          });
        },
      }),

      proposeHabitChange: tool({
        description: "Create a new habit (omit habitId) OR edit an existing habit's title, description, category, cadenceType, scheduledDays, weeklyTargetCount, preferredTime, energyNeed, place, tags, linkedProjectId, autoSyncDailyTask, or archive status (pass habitId from findWritableHabits or prior executed turn).",
        inputSchema: CreateHabitProposalSchema.omit({ proposalType: true, linkedProjectName: true })
          .partial()
          .extend({
            summary: z.string().trim().min(1).max(240),
            habitId: UpdateHabitProposalSchema.shape.habitId.optional(),
            isArchived: z.boolean().optional(),
          }),
        execute: async ({ summary, habitId, isArchived, ...fields }) => {
          let linkedProjectName: string | null | undefined = undefined;
          if (fields.linkedProjectId !== undefined) {
            if (fields.linkedProjectId) {
              const proj = await workspace.assertCanWriteProject(verifiedUserId, fields.linkedProjectId);
              linkedProjectName = proj.name;
            } else {
              linkedProjectName = null;
            }
          }
          if (!habitId) {
            if (!fields.title?.trim()) {
              throw new AgentValidationError("A habit title is required to create a new habit.");
            }
            const payload = CreateHabitProposalSchema.parse({
              proposalType: "habit.create",
              ...fields,
              title: fields.title.trim(),
              linkedProjectName: linkedProjectName ?? null,
            });
            return persistProposal(summary, payload);
          }
          const existing = await workspace.getOwnedHabit(verifiedUserId, habitId);
          const hasAnyField = Object.values(fields).some((v) => v !== undefined) || isArchived !== undefined;
          if (!hasAnyField) {
            throw new AgentValidationError("Specify what should change in the habit.");
          }
          const payload = UpdateHabitProposalSchema.parse({
            proposalType: "habit.update",
            habitId: existing.id,
            habitTitle: existing.title,
            expectedUpdatedAt: existing.updatedAt,
            ...fields,
            ...(fields.linkedProjectId !== undefined ? { linkedProjectName } : {}),
            ...(isArchived !== undefined ? { isArchived } : {}),
          });
          return persistProposal(summary, payload);
        },
      }),

      proposeProjectChange: tool({
        description: "Create a new project with a name, or update an owned project's name or description using its verified ID. Omit projectId for creation.",
        inputSchema: CreateProjectProposalSchema.pick({ name: true, description: true }).partial()
          .extend({
            projectId: UpdateProjectProposalSchema.shape.projectId.optional(),
            summary: z.string().trim().min(1).max(240),
          }),
        execute: async ({ projectId, summary, name, description }) => {
          if (!projectId) {
            if (!name) throw new AgentValidationError("A project name is required.");
            return persistProposal(summary, { proposalType: "project.create", name, description });
          }
          if (name === undefined && description === undefined) {
            throw new AgentValidationError("Specify what should change in the project.");
          }
          const project = await workspace.getOwnedProject(verifiedUserId, projectId);
          await workspace.assertCanWriteProject(verifiedUserId, projectId);
          return persistProposal(summary, {
            proposalType: "project.update", projectId, projectName: project.name,
            expectedUpdatedAt: project.updatedAt, name, description,
          });
        },
      }),

      proposeWorkspaceBundle: tool({
        description: "Prepare ONE atomic proposal for any combination of related/nested AND unrelated project, task, note, reminder, habit, habit check-in, and Operation changes (up to 24 changes). Include the whole request. Use a prior item's local id in projectRef, targetRef, linkedProjectRef, or habitRef for dependencies; omit projectRef for unrelated standalone/personal items. Use UTC times returned by resolveLocalTimes when explicit times are mentioned.",
        inputSchema: bundleInput,
        execute: async ({ changes }) => {
          const text = ctx.requestedScopeText ?? ctx.userText ?? "";
          let completed: typeof changes;
          let prepared: Awaited<ReturnType<typeof prepareWorkspaceBundle>>;
          let touchesSharedProject = false;
          try {
            completed = completeExplicitBundleFields(text, changes, resolvedTimes);
            validateWorkspaceBundleScope(text, completed);
            prepared = await prepareWorkspaceBundle(workspace, verifiedUserId, userTimezone, text,
              completed, () => { touchesSharedProject = true; });
            const getLocal = (ts: number) => workspace.getLocalDateInfo(userTimezone, ts);
            const hasUnresolvedTime = completed.some((change) => {
              const due = "dueAtUtcMs" in change ? change.dueAtUtcMs : null;
              const reminder = "remindAtUtcMs" in change ? change.remindAtUtcMs : null;
              return [due, reminder].some((time) => time != null && !resolvedTimes.has(time));
            });
            if (hasUnresolvedTime && !bundleTimesMatchRequest(text, prepared.payload.changes, getLocal)) {
              throw new AgentValidationError("Resolve the requested local times with resolveLocalTimes before preparing the plan.");
            }
          } catch (error) {
            if (!(error instanceof AgentDomainError) || error.statusCode >= 500) throw error;
            return {
              kind: "workspace.bundle_correction" as const,
              message: error.message.slice(0, 400),
              nextStep: "No changes were made. Call proposeWorkspaceBundle again with the complete corrected plan, or ask the user about any ambiguity.",
            };
          }
          return persistProposal(
            `Workspace plan · ${completed.length} ${completed.length === 1 ? "change" : "changes"}`,
            prepared.payload,
            { hasSecretBlockers: prepared.hasSecretBlockers, touchesSharedProject },
          );
        },
      }),

      proposeHabitCheckIn: tool({
        description:
          "Create an interactive Habit Check-In approval card with semantic matches, extracted micro-notes (e.g. \"Learned meaning of 'Polyglot'\"), and time-aware statuses ('done', 'missed', 'skipped', or 'remind_later'). ALWAYS call getHabitsForDate first.",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          entries: z
            .array(
              z.object({
                habitId: z.string().min(1),
                habitTitle: z.string().trim().min(1).max(160).optional(),
                status: z.enum(["done", "missed", "skipped", "remind_later"]),
                note: HabitCheckInProposalSchema.shape.entries.element.shape.note,
                missReason: z.string().max(64).nullable().optional(),
                remindAtUtcMs: z.number().int().positive().nullable().optional(),
                reasoning: z.string().max(240).nullable().optional(),
              })
            )
            .min(1)
            .max(30),
        }),
        execute: async ({ summary, dateKey, entries }) => {
          const monthWs = await workspace.habitService.getMonthWorkspace(
            verifiedUserId,
            userTimezone,
            { yearMonth: dateKey.slice(0, 7) }
          );
          const ownedById = new Map(
            monthWs.allHabits.map((h) => [h.id, h])
          );

          const wantsHabitReminder =
            !scopeText.trim() ||
            /\b(?:remind|reminder|later|tonight|this evening|still plan|haven['’]?t done yet)\b/i.test(scopeText);
          const filteredEntries = wantsHabitReminder
            ? entries
            : entries.filter((entry) => entry.status !== "remind_later");
          if (filteredEntries.length === 0) {
            throw new AgentValidationError(
              "The user did not ask for a habit reminder. Log only the habits they asked to mark as done, missed, or skipped."
            );
          }

          const verifiedEntries = filteredEntries.map((entry) => {
            const habit = ownedById.get(entry.habitId);
            if (!habit) {
              throw new Error(
                `Habit "${entry.habitId}" does not belong to the signed-in user.`
              );
            }
            return {
              habitId: habit.id,
              habitTitle: habit.title,
              status: entry.status,
              note: entry.note ?? null,
              missReason: entry.missReason ?? null,
              remindAtUtcMs: entry.status === "remind_later" ? (entry.remindAtUtcMs ?? null) : null,
              reasoning: entry.reasoning ?? null,
            };
          });

          const payload = HabitCheckInProposalSchema.parse({
            proposalType: "habit.check_in",
            dateKey,
            timezone: userTimezone,
            entries: verifiedEntries,
          });

          return persistProposal(summary, payload, {
            habits: monthWs.habits.map((habit) => ({
              id: habit.id,
              title: habit.title,
              preferredTime: habit.preferredTime,
              hasLog: Boolean(monthWs.logsByKey[`${habit.id}::${dateKey}`]),
            })),
          });
        },
      }),

      proposeHabitMonthRollover: tool({
        description:
          "Create a reviewable Monthly Habit Rollover diff card (Keeping / Adding / Archiving + unmatched warnings). Safely archives removed habits so historical logs are never lost.",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          sourceYearMonth: z.string().regex(/^\d{4}-\d{2}$/),
          targetYearMonth: z.string().regex(/^\d{4}-\d{2}$/),
          keepHabitIds: z.array(z.string().min(1)).max(60).optional(),
          dropHabitNamesOrIds: z.array(z.string().min(1)).max(60).optional(),
          addHabits: z
            .array(
              z.object({
                title: z.string().trim().min(1).max(160),
                description: z.string().max(500).nullable().optional(),
                cadence: z.enum(PROPOSAL_HABIT_CADENCES).default("daily"),
                scheduledDays: z
                  .array(z.number().int().min(0).max(6))
                  .nullable()
                  .optional(),
                preferredTime: z
                  .string()
                  .regex(/^\d{2}:\d{2}$/)
                  .nullable()
                  .optional(),
              })
            )
            .max(30)
            .default([]),
        }),
        execute: async ({
          summary,
          sourceYearMonth,
          targetYearMonth,
          keepHabitIds,
          dropHabitNamesOrIds,
          addHabits,
        }) => {
          const sourceWs = await workspace.habitService.getMonthWorkspace(
            verifiedUserId,
            userTimezone,
            { yearMonth: sourceYearMonth }
          );
          const sourceHabits = sourceWs.habits;
          const dropSet = new Set<string>();
          const unmatchedWarnings: string[] = [];

          for (const rawDrop of dropHabitNamesOrIds ?? []) {
            const byId = sourceHabits.find((h) => h.id === rawDrop);
            if (byId) {
              dropSet.add(byId.id);
              continue;
            }
            const matched = matchHabitByName(rawDrop, sourceHabits);
            if (matched) {
              dropSet.add(matched.id);
            } else {
              unmatchedWarnings.push(
                `Could not match "${rawDrop}" in ${sourceYearMonth}'s habit roster.`
              );
            }
          }

          const explicitKeepSet = keepHabitIds ? new Set(keepHabitIds) : null;
          const keep: Array<{
            habitId: string;
            title: string;
            cadence: (typeof PROPOSAL_HABIT_CADENCES)[number];
          }> = [];
          const archive: Array<{ habitId: string; title: string }> = [];

          for (const h of sourceHabits) {
            if (dropSet.has(h.id)) {
              archive.push({ habitId: h.id, title: h.title });
            } else if (!explicitKeepSet || explicitKeepSet.has(h.id)) {
              keep.push({
                habitId: h.id,
                title: h.title,
                cadence: h.cadenceType,
              });
            } else {
              archive.push({ habitId: h.id, title: h.title });
            }
          }

          const payload = HabitMonthRolloverProposalSchema.parse({
            proposalType: "habit.month_rollover",
            sourceYearMonth,
            targetYearMonth,
            keep,
            add: addHabits,
            archive,
            unmatchedWarnings,
          });

          return persistProposal(summary, payload);
        },
      }),

      proposeOperationRevision: tool({
        description: "Edit an owned Operation's metadata (title, summary, domain, difficulty, estimatedMinutes, tags, prerequisites, variables) and/or steps (add, update, move, remove) after reading getOperationDetails. Save privately. Make a private revision copy if the original is shared. Use existing step keys for update, move and remove. Null afterStepKey inserts at the beginning, omitted appends.",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          operationId: ReviseOperationDraftProposalSchema.shape.operationId,
          expectedEditVersion: ReviseOperationDraftProposalSchema.shape.expectedEditVersion.optional(),
          metadata: OperationMetadataPatchSchema.optional(),
          changes: ReviseOperationDraftProposalSchema.shape.changes.default([]),
        }),
        execute: async ({ summary, operationId, expectedEditVersion, metadata, changes = [] }) => {
          const detail = await workspace.operationService.getOperationDetail(verifiedUserId, operationId);
          const operation = detail.operation;
          if (operation.ownerId !== verifiedUserId || operation.isArchived) {
            throw new AgentValidationError("Choose an active operation you own.");
          }
          if (expectedEditVersion !== undefined && operation.editVersion !== expectedEditVersion) {
            throw new AgentValidationError("Read the operation again before proposing a revision.");
          }
          const hasMeta = Boolean(metadata && Object.values(metadata).some((v) => v !== undefined));
          if (!hasMeta && changes.length === 0) {
            throw new AgentValidationError("Specify at least one metadata edit or step change for this Operation.");
          }
          const steps = changes.length > 0
            ? workspace.buildOperationRevisionSteps(detail.currentVersion.steps, changes)
            : detail.currentVersion.steps;
          const report = scanOperationForSecrets({
            title: metadata?.title ?? operation.title,
            summary: metadata?.summary ?? operation.summary,
            steps,
            variables: detail.currentVersion.variables,
            prerequisites: detail.currentVersion.prerequisites,
          });
          if (report.blockers.length) throw new AgentValidationError("Remove hardcoded secrets from the revision before saving it.");
          return persistProposal(summary, {
            proposalType: "operation.revise_draft",
            operationId,
            operationTitle: operation.title,
            expectedEditVersion: operation.editVersion,
            saveAsCopy: !await workspace.canReviseOperationInPlace(verifiedUserId, operation),
            metadata,
            changes,
            secretScanFindings: report.findings.slice(0, 50).map((finding) => ({
              field: finding.location, ruleId: finding.ruleId, label: finding.ruleLabel, snippet: finding.redactedMatch,
            })),
          }, { hasSecretBlockers: report.blockers.length > 0 });
        },
      }),

      proposeOperationDraft: tool({
        description:
          "Draft a structured Universal Operation blueprint (from web research OR user prose/notes) for ANY domain (general, tech, cooking, fitness, diy, business, study). Runs server-side Secret Scanner and ALWAYS locks visibility to 'private'.",
        inputSchema: z.object({
          summaryMessage: z.string().trim().min(1).max(240),
          title: z.string().trim().min(1).max(160),
          summary: z.string().trim().min(1).max(400),
          domain: z.enum(PROPOSAL_OPERATION_DOMAINS).default("general"),
          difficulty: z
            .enum(PROPOSAL_OPERATION_DIFFICULTIES)
            .nullable()
            .optional(),
          estimatedMinutes: z
            .number()
            .int()
            .min(1)
            .max(10_080)
            .nullable()
            .optional(),
          tags: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
          prerequisites: z
            .array(
              z.object({
                label: z.string().trim().min(1).max(200),
                detail: z.string().max(400).nullable().optional(),
              })
            )
            .max(50)
            .default([]),
          variables: z
            .array(
              z.object({
                key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
                label: z.string().trim().min(1).max(80),
                type: z
                  .enum(["text", "number", "select", "secret"])
                  .default("text"),
                required: z.boolean().default(false),
                defaultValue: z.string().max(240).nullable().optional(),
                options: z.array(z.string().min(1).max(120)).max(30).optional(),
                placeholder: z.string().max(160).nullable().optional(),
              })
            )
            .max(30)
            .default([]),
          steps: z
            .array(
              z.object({
                title: z.string().trim().min(1).max(200),
                bodyMarkdown: z.string().max(12_000).default(""),
                type: z
                  .enum(["action", "command", "decision", "caution"])
                  .default("action"),
                codeBlock: z
                  .object({
                    language: z.string().trim().min(1).max(32).default("bash"),
                    content: z.string().max(8_000),
                  })
                  .nullable()
                  .optional(),
                timerSeconds: z
                  .number()
                  .int()
                  .min(1)
                  .max(86_400)
                  .nullable()
                  .optional(),
                verificationCue: z.string().max(500).nullable().optional(),
                rollbackHint: z.string().max(1_000).nullable().optional(),
                branchHint: z.string().max(500).nullable().optional(),
              })
            )
            .min(1)
            .max(50),
          citations: z
            .array(
              z.object({
                title: z.string().trim().min(1).max(200),
                url: z.string().url().max(600),
              })
            )
            .max(12)
            .default([]),
        }),
        execute: async ({
          summaryMessage,
          title,
          summary,
          domain,
          difficulty,
          estimatedMinutes,
          tags = [],
          prerequisites = [],
          variables = [],
          steps,
          citations = [],
        }) => {
          // Strip any accidental defaultValue on secret variables
          const sanitizedVariables = variables.map((v) => ({
            ...v,
            defaultValue: v.type === "secret" ? null : v.defaultValue ?? null,
          }));

          const scanVars: OperationVariable[] = sanitizedVariables.map((v) => ({
            key: v.key,
            label: v.label,
            type: v.type,
            required: v.required,
            ...(v.type !== "secret" && v.defaultValue
              ? { defaultValue: v.defaultValue }
              : {}),
            ...(v.type === "select" && v.options?.length
              ? { options: v.options }
              : {}),
          }));
          const scanPrereqs: OperationPrerequisite[] = prerequisites.map(
            (p, idx) => ({
              id: `prereq_${idx + 1}`,
              label: p.label,
              ...(p.detail ? { detail: p.detail } : {}),
            })
          );
          const scanSteps: OperationStep[] = steps.map((s, idx) => ({
            key: `step_${idx + 1}`,
            position: `a${String(idx).padStart(4, "0")}`,
            type: s.type,
            title: s.title,
            bodyMarkdown: s.bodyMarkdown,
            codeBlock: s.codeBlock ?? null,
            timerSeconds: s.timerSeconds ?? null,
            verificationCue: s.verificationCue ?? null,
            rollbackHint: s.rollbackHint ?? null,
            branchHint: s.branchHint ?? null,
          }));

          const report = scanOperationForSecrets({
            title,
            summary,
            variables: scanVars,
            prerequisites: scanPrereqs,
            steps: scanSteps,
          });

          const payload = CreateOperationDraftProposalSchema.parse({
            proposalType: "operation.create_draft",
            title,
            summary,
            domain,
            difficulty: difficulty ?? null,
            estimatedMinutes: estimatedMinutes ?? null,
            tags,
            prerequisites,
            variables: sanitizedVariables,
            // Hard-locked visibility: always private
            visibility: "private",
            steps,
            secretScanFindings: report.findings.map((f) => ({
              field: f.location,
              ruleId: f.ruleId,
              label: f.ruleLabel,
              snippet: f.redactedMatch,
            })),
            citations,
          });

          return persistProposal(summaryMessage, payload, {
            hasSecretBlockers: report.blockers.length > 0,
          });
        },
      }),
    };
    return recordVerifiedReads(tools, evidence);
  }
}


function parseTags(tagsJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(tagsJson);
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string").slice(0, 12) : [];
  } catch {
    return [];
  }
}

/** Compact, model-facing digest of a habit range result (the user sees the full card). */
export function summarizeHabitRangeForModel(result: HabitAnalyticsRangeResult): string {
  const highlight = (label: string, value: HabitAnalyticsRangeResult["best"]) =>
    value ? `${label}: ${value.title} ${value.ratePct}%${value.tiedTitles.length ? ` (tied with ${value.tiedTitles.join(", ")})` : ""}` : `${label}: none`;
  // Give the model every denominator so it never has to derive one.
  const achieved = result.series.reduce((sum, series) => sum + series.achievedUnits, 0);
  const target = result.series.reduce((sum, series) => sum + series.targetUnits, 0);
  const skipped = result.series.reduce((sum, series) => sum + series.skippedDays, 0);
  const unlogged = result.series.reduce((sum, series) => sum + series.unloggedDays, 0);
  const unit = result.series.some((series) => series.cadenceType === "weekly_target") ? "scheduled check-ins" : "scheduled days";
  const merged = result.duplicateRowsMerged;
  const lines = [
    `Habit consistency for ${result.range.label} (${result.range.startDate} to ${result.range.endDate}, today ${result.todayDateKey}).`,
    `${result.totalSeries} habits from ${result.totalHabitRows} habit rows${merged ? ` (${merged} duplicate ${merged === 1 ? "row" : "rows"} merged by title)` : ""}.`,
    `Average habit consistency ${result.averageHabitRatePct ?? "n/a"}% (mean of each habit's rate).`,
    `Overall ${result.weightedRatePct ?? "n/a"}% = ${achieved} of ${target} ${unit} done; ${result.totalCompletedDays} days done, ${result.totalMissedDays} missed, ${skipped} skipped (excluded), ${unlogged} not logged yet (counted as not done). Quote these totals as given; do not add or subtract them.`,
    `Ranking needs at least ${result.minEligibleDays} scheduled days.`,
    highlight("Most consistent", result.best),
    highlight("Least consistent", result.worst),
    `Tracked for at least ${result.sustainedMinMonths} months — ${highlight("most consistent", result.bestSustained)}; ${highlight("least consistent", result.worstSustained)}.`,
    result.bestMonth ? `Best month ${result.bestMonth.label} ${result.bestMonth.ratePct}%, weakest month ${result.worstMonth?.label} ${result.worstMonth?.ratePct}%.` : "No monthly data.",
    `Monthly trend: ${result.monthlyTrend.map((point) => `${point.label} ${point.ratePct ?? "–"}%`).join(", ")}.`,
    "Habits (title | consistency % | done | missed | skipped | unlogged | scheduled days | current streak | best streak | months | ranked):",
    ...result.series.slice(0, 60).map((series) =>
      `${series.title} | ${series.completionRatePct ?? "–"} | ${series.completedDays} | ${series.missedDays} | ${series.skippedDays} | ${series.unloggedDays} | ${series.scheduledElapsedDays} | ${series.currentStreak} ${series.streakUnit} | ${series.bestStreak} ${series.streakUnit} | ${series.activeMonths} | ${series.eligibleForRanking ? "yes" : "too new"}`),
    result.series.length > 60 ? `…and ${result.series.length - 60} more habits shown in the ranked list.` : "",
    "The user already sees a KPI row, a monthly chart, and a ranked list with these exact numbers. Answer in 1–3 sentences quoting the numbers above; do not repeat the list or draw the same visual.",
  ];
  return lines.filter(Boolean).join("\n");
}

/** Reads whose numbers and names may back a visual or widget in the same turn. */
const VERIFIED_READ_TOOLS: ReadonlySet<string> = new Set([
  "getWorkspaceAnalytics", "getHabitAnalyticsRange", "readNote", "getHabitCircleStatus", "listOperationRuns", "readWorkspace",
  "getWorkspaceSnapshot", "findWritableNotes", "findWritableHabits", "findWritableReminders", "getTasks", "getHabitsForDate",
  "getHabitMonthSummary", "semanticSearchWorkspace", "findOwnedOperations", "getOperationDetails",
]);

/** Marks the turn as grounded only after a read has actually succeeded. */
function recordVerifiedReads(tools: ToolSet, evidence: TurnEvidence): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, definition]) => {
    const execute = definition.execute as ((input: unknown, options: unknown) => unknown) | undefined;
    if (!execute || !VERIFIED_READ_TOOLS.has(name)) return [name, definition];
    return [name, {
      ...definition,
      execute: async (input: unknown, options: unknown) => {
        const output = await execute(input, options);
        evidence.hasVerifiedRead = true;
        return output;
      },
    }];
  })) as ToolSet;
}
