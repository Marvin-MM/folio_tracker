import { createClient } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@repo/db/schema";
import {
  habitLogs,
  habits,
  notes,
  operations,
  projects,
  reminders,
  tasks,
  users,
} from "@repo/db/schema";
import type { ProposalToolOutput } from "@repo/contracts";
import { TursoAgentThreadRepository } from "../adapters/outbound/persistence/turso-agent-thread-repository";
import { TursoProposalUnitOfWork } from "../adapters/outbound/workspace/proposal-unit-of-work";
import { WorkspaceAcidAdapter } from "../adapters/outbound/workspace/workspace-acid-adapter";
import { WorkspaceToolFactory } from "../adapters/outbound/workspace/tool-factory";
import { ProposalLifecycleService } from "../application/services/proposal-lifecycle-service";
import { evaluateAutoExecutionPolicy } from "../domain/policies/auto-approval-policy";
import { selectToolsForTurn } from "../domain/policies/prompt-policy";
import type { AiRegistryPort } from "../application/ports/outbound/ai-registry-port";
import type { QuotaPort } from "../application/ports/outbound/quota-port";
import type { PromptGuardPort } from "../application/ports/outbound/prompt-guard-port";
import type { WebResearchPort } from "../application/ports/outbound/web-research-port";
import type { SearchVectorsUseCase } from "../application/ports/inbound/search-vectors-use-case";

const MIGRATIONS_DIR = path.resolve(__dirname, "../../../../packages/db/drizzle");

async function execTool<T = unknown>(
  toolObj: unknown,
  args: Record<string, unknown>
): Promise<T> {
  const fn = (toolObj as { execute?: (a: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<T> })?.execute;
  if (!fn) throw new Error("Tool has no execute handler");
  return fn(args, { toolCallId: "test-call", messages: [] });
}

describe("Panda Production Readiness — Universal Bundles, Full CRUD Edits, Zero-Duplicate Follow-Ups & True Auto Mode", () => {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client, { schema });
  const workspace = new WorkspaceAcidAdapter({ database: db });
  const threadRepo = new TursoAgentThreadRepository(db);
  const proposalService = new ProposalLifecycleService(new TursoProposalUnitOfWork(db));

  const aiRegistry: AiRegistryPort = {
    getSnapshot: async () => ({
      providers: [],
      credentials: [],
      models: [],
      routingRules: [],
      quotaPolicy: {
        dailyStandardTurns: 500,
        dailyResearchRuns: 50,
        maxStepsPerTurn: 8,
        maxOutputTokensPerTurn: 4096,
      },
    }),
    getModelTarget: async () => null,
    decryptCredentialKey: async () => "test-key",
    recordModelProbeResult: async () => {},
    bustCache: () => {},
  };
  const quota: QuotaPort = {
    consumeOrThrow: async (input) => ({
      allowed: true,
      bucket: input.bucket,
      used: 1,
      remaining: input.limit - 1,
      limit: input.limit,
      resetAtMs: Date.now() + 86_400_000,
    }),
    getUsage: async (input) => ({
      allowed: true,
      bucket: input.bucket,
      used: 0,
      remaining: input.limit,
      limit: input.limit,
      resetAtMs: Date.now() + 86_400_000,
    }),
  };
  const promptGuard: PromptGuardPort = {
    screenUntrustedText: async (text, sourceLabel) => ({
      status: "safe",
      quarantined: false,
      safeContent: text,
      sourceLabel,
      confidenceScore: 0,
      reason: "safe",
    }),
  };
  const webResearch: WebResearchPort = {
    search: async () => [],
    fetchAndExtract: async () => {
      throw new Error("unused");
    },
    researchQuery: async (query) => ({ query, hits: [], documents: [], quarantinedCount: 0 }),
  };
  const searchVectors: SearchVectorsUseCase = {
    execute: async () => [],
  };

  const toolFactory = new WorkspaceToolFactory({
    workspace,
    proposals: proposalService,
    threadRepo,
    searchVectors,
    webResearch,
    promptGuard,
    quota,
    aiRegistry,
  });

  const userId = "user-prod-1";
  let threadId = "";

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    await db.insert(users).values({
      id: userId,
      name: "Alex",
      email: "alex@example.com",
      emailVerified: true,
      timezone: "UTC",
      assistantAutoApply: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const thread = await threadRepo.createThread({ userId, title: "Prod readiness" });
    threadId = thread.id;
  });

  afterAll(() => {
    client.close();
  });

  it("executes a universal compound bundle mixing nested new-project items, unrelated standalone items, habit create + check-in, and private Operation draft in Auto Mode, and cleanly undoes everything", async () => {
    const prompt =
      'Create a project called "Q4 Launch" with a task "Ship announcement" assigned to me and a note "Launch brief" inside it, plus an unrelated personal task "Buy coffee beans", a new daily habit "Evening stretch" marked done today, and draft a private Operation "Release checklist".';
    const tools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId,
      userTimezone: "UTC",
      nowLocalIso: new Date().toISOString(),
      userText: prompt,
      requestedScopeText: prompt,
      approvalMode: "auto",
    });

    const todayKey = workspace.getLocalDateInfo("UTC").dateKey;
    const futureMs = Date.now() + 2 * 60 * 60 * 1000;
    // Resolve local time first or use schedule
    const resolved = await execTool<{ times: Array<{ utcMs: number }> }>(tools.resolveLocalTimes, {
      times: [{ date: todayKey, time: "23:55" }],
    });
    const remindMs = resolved.times[0]?.utcMs ?? futureMs;

    const result = await execTool<ProposalToolOutput>(tools.proposeWorkspaceBundle, {
      changes: [
        { id: "proj1", kind: "project.create", name: "Q4 Launch", description: "Launch HQ" },
        { id: "t_nested", kind: "task.create", title: "Ship announcement", projectRef: "proj1", assigneeId: "self", priority: "high" },
        { id: "n_nested", kind: "note.create", title: "Launch brief", content: "Key milestones", tags: ["launch"], projectRef: "proj1", remindAtUtcMs: remindMs > Date.now() ? remindMs : futureMs },
        { id: "t_unrelated", kind: "task.create", title: "Buy coffee beans", projectId: null },
        { id: "h_new", kind: "habit.create", title: "Evening stretch", cadenceType: "daily", preferredTime: "20:30" },
        { id: "h_log", kind: "habit.check_in", dateKey: todayKey, entries: [{ habitRef: "h_new", status: "done", note: "15 minutes" }] },
        {
          id: "op_new",
          kind: "operation.create_draft",
          title: "Release checklist",
          summary: "Step-by-step release procedure",
          domain: "tech",
          steps: [{ title: "Verify tests", bodyMarkdown: "Run full CI suite", type: "action" }],
        },
      ],
    });

    expect(result.status).toBe("executed");
    expect(result.execution?.actionLogId).toBeTruthy();
    expect(result.execution?.affectedEntities?.length).toBeGreaterThanOrEqual(6);

    const [createdProject] = await db.select().from(projects).where(eq(projects.name, "Q4 Launch"));
    expect(createdProject).toBeTruthy();

    const allTasks = await db.select().from(tasks).where(eq(tasks.userId, userId));
    const nestedTask = allTasks.find((t) => t.title === "Ship announcement");
    const unrelatedTask = allTasks.find((t) => t.title === "Buy coffee beans");
    expect(nestedTask?.projectId).toBe(createdProject!.id);
    expect(nestedTask?.assigneeId).toBe(userId);
    expect(unrelatedTask?.projectId).toBeNull();

    const [createdNote] = await db.select().from(notes).where(eq(notes.title, "Launch brief"));
    expect(createdNote?.projectId).toBe(createdProject!.id);

    const [createdHabit] = await db.select().from(habits).where(eq(habits.title, "Evening stretch"));
    expect(createdHabit).toBeTruthy();
    const [createdLog] = await db.select().from(habitLogs).where(eq(habitLogs.habitId, createdHabit!.id));
    expect(createdLog?.status).toBe("done");

    const [createdOp] = await db.select().from(operations).where(eq(operations.title, "Release checklist"));
    expect(createdOp?.visibility).toBe("private");
    expect(createdOp?.status).toBe("draft");

    // 1-Click Undo restores the entire workspace cleanly!
    const undone = await proposalService.undoAction({
      userId,
      timezone: "UTC",
      actionLogId: result.execution!.actionLogId,
    });
    expect(undone.status).toBe("undone");

    expect((await db.select().from(projects).where(eq(projects.name, "Q4 Launch"))).length).toBe(0);
    expect((await db.select().from(tasks).where(eq(tasks.title, "Buy coffee beans"))).length).toBe(0);
    expect((await db.select().from(habits).where(eq(habits.title, "Evening stretch"))).length).toBe(0);
    expect((await db.select().from(operations).where(eq(operations.title, "Release checklist"))).length).toBe(0);
  });

  it("supports standalone Habit create & edit, Reminder schedule/reschedule/cancel, Operation metadata edit, and Task project move with full 24h Undo", async () => {
    const makeTools = (text: string) =>
      toolFactory.createToolsForTurn({
        verifiedUserId: userId,
        threadId,
        userTimezone: "UTC",
        nowLocalIso: new Date().toISOString(),
        userText: text,
        requestedScopeText: text,
        approvalMode: "auto",
      });

    // 1. Habit create + edit + undo edit
    const createdHabitOut = await execTool<ProposalToolOutput>(
      makeTools("Create a daily habit called Morning journaling at 07:30").proposeHabitChange,
      { summary: "Create habit", title: "Morning journaling", cadenceType: "daily", preferredTime: "07:30" },
    );
    expect(createdHabitOut.status).toBe("executed");
    const habitId = createdHabitOut.execution?.affectedEntities?.[0]?.id;
    expect(habitId).toBeTruthy();

    const editedHabitOut = await execTool<ProposalToolOutput>(
      makeTools("Rename Morning journaling habit to Deep journaling at 08:00").proposeHabitChange,
      { summary: "Edit habit", habitId, title: "Deep journaling", preferredTime: "08:00" },
    );
    expect(editedHabitOut.status).toBe("executed");
    const [updatedHabit] = await db.select().from(habits).where(eq(habits.id, habitId!));
    expect(updatedHabit?.title).toBe("Deep journaling");
    expect(updatedHabit?.preferredTime).toBe("08:00");

    await proposalService.undoAction({ userId, timezone: "UTC", actionLogId: editedHabitOut.execution!.actionLogId });
    const [restoredHabit] = await db.select().from(habits).where(eq(habits.id, habitId!));
    expect(restoredHabit?.title).toBe("Morning journaling");
    expect(restoredHabit?.preferredTime).toBe("07:30");

    // 2. Task create + project move + reminder schedule/reschedule/cancel + undo
    const projOut = await execTool<ProposalToolOutput>(
      makeTools("Create project Ops").proposeProjectChange,
      { summary: "Create Ops", name: "Ops" },
    );
    const projectId = projOut.execution?.affectedEntities?.[0]?.id;
    expect(projectId).toBeTruthy();

    const taskOut = await execTool<ProposalToolOutput>(
      makeTools("Add task Audit backups").proposeTaskActions,
      { summary: "Add task", actions: [{ id: "a1", kind: "create", title: "Audit backups" }] },
    );
    const taskId = taskOut.execution?.affectedEntities?.find((e) => e.entityType === "task")?.id;
    expect(taskId).toBeTruthy();

    const movedOut = await execTool<ProposalToolOutput>(
      makeTools("Move Audit backups into Ops project").proposeTaskActions,
      { summary: "Move task", actions: [{ id: "a2", kind: "update", taskId, title: "Audit backups", projectId }] },
    );
    expect(movedOut.status).toBe("executed");
    const [movedTask] = await db.select().from(tasks).where(eq(tasks.id, taskId!));
    expect(movedTask?.projectId).toBe(projectId);

    const t1 = Date.now() + 3 * 60 * 60 * 1000;
    const t2 = Date.now() + 6 * 60 * 60 * 1000;
    const schedOut = await execTool<ProposalToolOutput>(
      makeTools("Remind me about Audit backups later").proposeReminderChange,
      { action: "schedule", summary: "Schedule reminder", targetType: "task", targetId: taskId, remindAtUtcMs: t1 },
    );
    expect(schedOut.status).toBe("executed");
    const reminderId = schedOut.execution?.affectedEntities?.[0]?.id;
    expect(reminderId).toBeTruthy();

    const reschedOut = await execTool<ProposalToolOutput>(
      makeTools("Reschedule Audit backups reminder").proposeReminderChange,
      { action: "reschedule", summary: "Reschedule", reminderId, remindAtUtcMs: t2 },
    );
    expect(reschedOut.status).toBe("executed");
    const [reschedRow] = await db.select().from(reminders).where(eq(reminders.id, reminderId!));
    expect(reschedRow?.remindAt).toBe(t2);

    const cancelOut = await execTool<ProposalToolOutput>(
      makeTools("Cancel Audit backups reminder").proposeReminderChange,
      { action: "cancel", summary: "Cancel", reminderId },
    );
    expect(cancelOut.status).toBe("executed");
    const [cancelledRow] = await db.select().from(reminders).where(eq(reminders.id, reminderId!));
    expect(cancelledRow?.status).toBe("cancelled");

    // Undo cancel restores active reminder!
    await proposalService.undoAction({ userId, timezone: "UTC", actionLogId: cancelOut.execution!.actionLogId });
    const [reopenedRow] = await db.select().from(reminders).where(eq(reminders.id, reminderId!));
    expect(reopenedRow?.status).toBe("scheduled");

    // 3. Operation metadata-only revision (rename + summary) + undo
    const opOut = await execTool<ProposalToolOutput>(
      makeTools("Draft an operation Deploy API").proposeOperationDraft,
      {
        summaryMessage: "Draft Deploy API",
        title: "Deploy API",
        summary: "Initial summary",
        domain: "tech",
        steps: [{ title: "Build container", bodyMarkdown: "docker build .", type: "command" }],
      },
    );
    const opId = opOut.execution?.affectedEntities?.[0]?.id;
    expect(opId).toBeTruthy();

    const revOut = await execTool<ProposalToolOutput>(
      makeTools("Actually rename that operation to Production API Rollout").proposeOperationRevision,
      {
        summary: "Rename operation",
        operationId: opId,
        metadata: { title: "Production API Rollout", summary: "Updated rollout checklist" },
        changes: [],
      },
    );
    expect(revOut.status).toBe("executed");
    const [revOp] = await db.select().from(operations).where(eq(operations.id, opId!));
    expect(revOp?.title).toBe("Production API Rollout");
    expect(revOp?.summary).toBe("Updated rollout checklist");

    await proposalService.undoAction({ userId, timezone: "UTC", actionLogId: revOut.execution!.actionLogId });
    const [revertedOp] = await db.select().from(operations).where(eq(operations.id, opId!));
    expect(revertedOp?.title).toBe("Deploy API");
  });

  it("routes follow-up correction turns to the right edit tools and allows natural Auto Mode phrasing without false-positive blocks", () => {
    const allTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId,
      userTimezone: "UTC",
      nowLocalIso: new Date().toISOString(),
      userText: "Fix that, you didn't do it right — rename it to Q4 Launch v2",
      approvalMode: "auto",
    });

    const forProjectEdit = selectToolsForTurn(allTools, "No, you didn't do it right — rename it to Q4 Launch v2", undefined, ["project.create"]);
    expect(Object.keys(forProjectEdit)).toContain("findWritableProjects");
    expect(Object.keys(forProjectEdit)).toContain("proposeProjectChange");

    const forBundleEdit = selectToolsForTurn(allTools, "Actually fix that, change the note text and task title", undefined, ["workspace.bundle", "task.create", "note.create"]);
    expect(Object.keys(forBundleEdit)).toContain("proposeWorkspaceBundle");
    expect(Object.keys(forBundleEdit)).toContain("findWritableTasks");
    expect(Object.keys(forBundleEdit)).toContain("findWritableNotes");

    const forHabitEdit = selectToolsForTurn(allTools, "Actually change it to 08:00", undefined, ["habit.create"]);
    expect(Object.keys(forHabitEdit)).toContain("findWritableHabits");
    expect(Object.keys(forHabitEdit)).toContain("proposeHabitChange");

    // Natural Auto Mode prompts with "don't" or polite conversational prefixes should execute cleanly
    expect(
      evaluateAutoExecutionPolicy({
        text: "Fix the task title to Ship v2, I don't want a reminder",
        payload: { proposalType: "task.update", taskId: "t1", title: "Ship v2" },
        today: "2026-12-06",
      }).allow
    ).toBe(true);

    expect(
      evaluateAutoExecutionPolicy({
        text: "Hey Panda, can you create a project called Alpha?",
        payload: { proposalType: "project.create", name: "Alpha" },
        today: "2026-12-06",
      }).allow
    ).toBe(true);

    // Explicit preview requests and forbidden escalations remain blocked
    expect(
      evaluateAutoExecutionPolicy({
        text: "Show me a proposal first before applying this task",
        payload: { proposalType: "task.create", title: "Draft", priority: "none" },
        today: "2026-12-06",
      }).allow
    ).toBe(false);

    expect(
      evaluateAutoExecutionPolicy({
        text: "Delete my account right now",
        payload: { proposalType: "project.create", name: "Nope" },
        today: "2026-12-06",
      }).allow
    ).toBe(false);
  });
});
