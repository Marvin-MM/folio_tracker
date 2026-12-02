import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  CreateNoteProposalSchema,
  CreateOperationDraftProposalSchema,
  HabitCheckInProposalSchema,
  HabitMonthRolloverProposalSchema,
  PROPOSAL_HABIT_CADENCES,
  PROPOSAL_OPERATION_DIFFICULTIES,
  PROPOSAL_OPERATION_DOMAINS,
  TaskActionItemSchema,
  uiActInputSchema,
  uiQueryInputSchema,
  uiSnapshotInputSchema,
  type ProposalToolOutput,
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
import { wrapUntrustedData } from "../../../domain/policies/prompt-guard-policy";
import {
  matchHabitByName,
  suggestUncompletedHabitStatus,
} from "../../../domain/policies/semantic-habit-policy";
import { WorkspaceAcidAdapter } from "./workspace-acid-adapter";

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
  "getTasks",
  "getHabitsForDate",
  "getHabitMonthSummary",
  "semanticSearchWorkspace",
  "getOperationDetails",
  "researchOperationTopic",
  // Plane 2 Tier 2: Mutating Proposal Tools (persist agent_proposals -> UI Card)
  "proposeTaskActions",
  "proposeNoteCreate",
  "proposeHabitCheckIn",
  "proposeHabitMonthRollover",
  "proposeOperationDraft",
] as const;

export interface WorkspaceToolFactoryDeps {
  readonly workspace: WorkspaceAcidAdapter;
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

    const persistProposal = async (
      summary: string,
      payload: ProposalToolOutput["payload"]
    ): Promise<ProposalToolOutput> => {
      const saved = await threadRepo.createProposal({
        threadId,
        userId: verifiedUserId,
        summary,
        payload,
      });
      return {
        proposalId: saved.id,
        threadId: saved.threadId,
        proposalType: saved.proposalType,
        summary: saved.summary,
        status: saved.status,
        expiresAtMs: saved.expiresAt,
        payload,
      };
    };

    return {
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
              name: p.name,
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

      getTasks: tool({
        description:
          "List the signed-in user's tasks for a specific view ('today', 'inbox', or 'upcoming').",
        inputSchema: z.object({
          view: z.enum(["today", "inbox", "upcoming"]).default("today"),
          includeCompleted: z.boolean().default(false),
        }),
        execute: async ({ view, includeCompleted }) => {
          const result =
            view === "inbox"
              ? await workspace.taskRepo.listInboxWithReminders(verifiedUserId)
              : view === "upcoming"
                ? await workspace.taskRepo.listUpcomingWithReminders(
                    verifiedUserId,
                    userTimezone
                  )
                : await workspace.taskRepo.listTodayWithReminders(
                    verifiedUserId,
                    userTimezone
                  );

          const filtered = includeCompleted
            ? result.items
            : result.items.filter((i) => i.task.status !== "done");

          return {
            view,
            timezone: userTimezone,
            count: filtered.length,
            tasks: filtered.slice(0, 40).map((item) => ({
              id: item.task.id,
              title: item.task.title,
              status: item.task.status,
              priority: item.task.priority,
              projectId: item.task.projectId,
              projectName: item.projectName,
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
              snippet: h.snippet,
            })),
          };
        },
      }),

      getOperationDetails: tool({
        description:
          "Read full details of an Operation blueprint (enforcing Folio's access control; collaborator-authored content is prompt-guarded and wrapped in <untrusted_data>).",
        inputSchema: z.object({
          operationId: z.string().trim().min(1).max(128),
        }),
        execute: async ({ operationId }) => {
          const detail = await workspace.operationService.getOperationDetail(
            verifiedUserId,
            operationId
          );

          const isForeignAuthor = detail.operation.ownerId !== verifiedUserId;
          const rawSummary = detail.operation.summary;
          const rawStepsText = detail.currentVersion.steps
            .map(
              (s, idx) =>
                `${idx + 1}. [${s.type}] ${s.title}: ${s.bodyMarkdown}${s.verificationCue ? ` (Verify: ${s.verificationCue})` : ""}`
            )
            .join("\n");

          if (isForeignAuthor) {
            const combinedText = `${detail.operation.title}\n${rawSummary}\n${rawStepsText}`;
            const verdict = await promptGuard.screenUntrustedText(
              combinedText,
              `operation:${detail.operation.id}`,
              abortSignal
            );
            if (verdict.quarantined) {
              return {
                operationId: detail.operation.id,
                title: detail.operation.title,
                quarantined: true,
                warning:
                  "This collaborator-authored operation contained suspicious prompt-injection patterns and was quarantined for safety.",
              };
            }
          }

          const wrapIfForeign = (text: string) =>
            isForeignAuthor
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
            variables: detail.currentVersion.variables.map((v) => ({
              key: v.key,
              label: v.label,
              type: v.type,
              required: v.required,
              defaultValue: v.type === "secret" ? "[redacted]" : v.defaultValue,
            })),
            steps: detail.currentVersion.steps.map((s, idx) => ({
              index: idx + 1,
              title: wrapIfForeign(s.title),
              type: s.type,
              bodyMarkdown: wrapIfForeign(s.bodyMarkdown),
              timerSeconds: s.timerSeconds ?? null,
              verificationCue: s.verificationCue
                ? wrapIfForeign(s.verificationCue)
                : null,
              rollbackHint: s.rollbackHint
                ? wrapIfForeign(s.rollbackHint)
                : null,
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

          return {
            query: research.query,
            quarantinedSourcesCount: research.quarantinedCount,
            citations: research.documents
              .filter((d) => !d.quarantined)
              .map((d) => ({
                title: d.title,
                url: d.finalUrl,
              })),
            sources: research.documents
              .filter((d) => !d.quarantined)
              .map((d) => ({
                title: d.title,
                url: d.finalUrl,
                excerpt: d.safeExcerpt,
              })),
          };
        },
      }),

      // ───────────────────────────────────────────────────────────────
      // PLANE 2 TIER 2: Mutating Proposal Tools (Persist -> UI Card)
      // ───────────────────────────────────────────────────────────────
      proposeTaskActions: tool({
        description:
          "Create a reviewable approval card to create, update, complete, reschedule, or attach reminders to one or more tasks. Never writes to the DB until the user approves.",
        inputSchema: z.object({
          summary: z.string().trim().min(1).max(240),
          actions: z.array(TaskActionItemSchema).min(1).max(20),
        }),
        execute: async ({ summary, actions }) => {
          // Verify project RBAC upfront before saving proposal
          for (const action of actions) {
            if (action.projectId) {
              await workspace.assertCanWriteProject(
                verifiedUserId,
                action.projectId
              );
            }
          }
          return persistProposal(summary, {
            proposalType: "task.actions",
            timezone: userTimezone,
            actions,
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
                note: z.string().max(500).nullable().optional(),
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

          const verifiedEntries = entries.map((entry) => {
            const habit = ownedById.get(entry.habitId);
            if (!habit) {
              throw new Error(
                `Habit "${entry.habitId}" does not belong to the signed-in user.`
              );
            }
            return {
              habitId: habit.id,
              habitTitle: entry.habitTitle || habit.title,
              status: entry.status,
              note: entry.note ?? null,
              missReason: entry.missReason ?? null,
              remindAtUtcMs: entry.remindAtUtcMs ?? null,
              reasoning: entry.reasoning ?? null,
            };
          });

          const payload = HabitCheckInProposalSchema.parse({
            proposalType: "habit.check_in",
            dateKey,
            timezone: userTimezone,
            entries: verifiedEntries,
          });

          return persistProposal(summary, payload);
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

          return persistProposal(summaryMessage, payload);
        },
      }),
    };
  }
}
