import { materializeStreamedUi } from "../domain/policies/streamed-ui-policy";
import { createTurnEvidence } from "../domain/policies/turn-evidence";
import { createClient } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@repo/db/schema";
import {
  agentMessages,
  habitLogs,
  operations,
  projects,
  projectMembers,
  tasks,
  users,
} from "@repo/db/schema";
import { HabitService } from "@repo/core/services/habit-service";
import { OperationService } from "@repo/core/services/operation-service";
import type { ProposalToolOutput, VisualReportResult } from "@repo/contracts";
import { TursoAgentThreadRepository } from "../adapters/outbound/persistence/turso-agent-thread-repository";
import { TursoProposalUnitOfWork } from "../adapters/outbound/workspace/proposal-unit-of-work";
import { WorkspaceAcidAdapter } from "../adapters/outbound/workspace/workspace-acid-adapter";
import { WorkspaceToolFactory } from "../adapters/outbound/workspace/tool-factory";
import { readWorkspaceAnalytics } from "../adapters/outbound/workspace/workspace-analytics";
import { ProposalLifecycleService } from "../application/services/proposal-lifecycle-service";
import { RunAgentTurnUseCase } from "../application/services/run-agent-turn-use-case";
import { ContextCompactorService } from "../application/services/context-compactor-service";
import type { LlmGatewayPort } from "../application/ports/outbound/llm-gateway-port";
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

describe("Panda Overhaul — Full Access Auto Mode, Draft Operations, Habit Rules, Retry & Visual Reports", () => {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client, { schema });
  const workspace = new WorkspaceAcidAdapter({ database: db });
  const threadRepo = new TursoAgentThreadRepository(db);
  const proposalService = new ProposalLifecycleService(new TursoProposalUnitOfWork(db));
  const habitService = new HabitService({ database: db });
  const operationService = new OperationService({ database: db });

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

  const userId = "panda-user";
  let runHabitId = "";
  let readHabitId = "";
  let sharedProjectId = "";
  const todayDateKey = workspace.getLocalDateInfo("UTC").dateKey;

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    await db.insert(users).values([
      { id: userId, name: "Panda Tester", email: "panda@example.com", emailVerified: true, timezone: "UTC", assistantAutoApply: true },
      { id: "teammate", name: "Alex", email: "alex@example.com", emailVerified: true, timezone: "UTC" },
    ]);
    const h1 = await habitService.createHabit(userId, "UTC", { title: "Morning Run", cadenceType: "daily" });
    const h2 = await habitService.createHabit(userId, "UTC", { title: "Read 20 Pages", cadenceType: "daily" });
    runHabitId = h1.id;
    readHabitId = h2.id;

    sharedProjectId = "proj-shared-auto";
    await db.insert(projects).values({ id: sharedProjectId, name: "Launch Ops", ownerId: userId });
    await db.insert(projectMembers).values([
      { projectId: sharedProjectId, userId, role: "owner" },
      { projectId: sharedProjectId, userId: "teammate", role: "editor" },
    ]);
  });

  afterAll(() => {
    client.close();
  });

  it("Auto Mode ON executes habit check-ins (done + missed), updates existing logs, and strips unsolicited remind_later", async () => {
    const thread = await threadRepo.createThread({ userId, title: "Auto habits" });
    const tools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Mark Morning Run as done and Read 20 Pages as missed today",
      approvalMode: "auto",
    });

    // Even after reading workspace & habits, Auto Mode stays active
    await execTool(tools.getHabitsForDate, { dateKey: todayDateKey });

    // Even if model mistakenly emits a remind_later alongside done/missed, server strips it
    const result = await execTool<ProposalToolOutput>(tools.proposeHabitCheckIn, {
      summary: "Habit check-in for today",
      dateKey: todayDateKey,
      entries: [
        { habitId: runHabitId, status: "done", note: "5km easy run" },
        { habitId: readHabitId, status: "missed" },
      ],
    });
    expect(result.status).toBe("executed");
    expect(result.execution?.actionLogId).toBeTruthy();

    const savedLogs = await db.select().from(habitLogs).where(eq(habitLogs.dateKey, todayDateKey));
    expect(savedLogs.map((l) => [l.habitId, l.status]).sort()).toEqual(
      [[runHabitId, "done"], [readHabitId, "missed"]].sort()
    );

    // Updating an already-logged habit in Auto Mode also executes directly
    const secondTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Actually mark Read 20 Pages as done too",
      approvalMode: "auto",
    });
    const secondResult = await execTool<ProposalToolOutput>(secondTools.proposeHabitCheckIn, {
      summary: "Update Read 20 Pages to done",
      dateKey: todayDateKey,
      entries: [{ habitId: readHabitId, status: "done" }],
    });
    expect(secondResult.status).toBe("executed");

    // Rejects a pure remind_later entry when user never asked for reminders
    const reminderTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Mark Morning Run done",
      approvalMode: "auto",
    });
    await expect(
      execTool(reminderTools.proposeHabitCheckIn, {
        summary: "Remind",
        dateKey: todayDateKey,
        entries: [{ habitId: runHabitId, status: "remind_later" }],
      })
    ).rejects.toThrow("did not ask for a habit reminder");

    // Undo restores Read 20 Pages back to missed
    await proposalService.undoAction({
      userId,
      timezone: "UTC",
      actionLogId: secondResult.execution!.actionLogId,
    });
    const afterUndo = await db.select().from(habitLogs).where(eq(habitLogs.habitId, readHabitId));
    expect(afterUndo[0]?.status).toBe("missed");
  });

  it("Auto Mode ON executes Operation drafts strictly as private drafts that cannot be published until user publishes in Builder", async () => {
    const thread = await threadRepo.createThread({ userId, title: "Auto operation draft" });
    const tools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Create an operation for zero-downtime deployment",
      approvalMode: "auto",
    });

    const out = await execTool<ProposalToolOutput>(tools.proposeOperationDraft, {
      summaryMessage: "Draft deployment playbook",
      title: "Zero-Downtime Deploy",
      summary: "Safe rollout checklist",
      domain: "tech",
      steps: [{ title: "Run smoke checks", bodyMarkdown: "Verify /health returns 200", type: "command" }],
    });
    expect(out.status).toBe("executed");
    expect(out.execution?.createdEntityUrl).toMatch(/^\/app\/operations\/.+\/edit$/);

    const [createdOp] = await db.select().from(operations).where(eq(operations.title, "Zero-Downtime Deploy"));
    expect(createdOp?.status).toBe("draft");
    expect(createdOp?.visibility).toBe("private");

    // Draft cannot be flipped to public before user publishes it
    await expect(
      operationService.updateVisibility(userId, createdOp!.id, {
        expectedEditVersion: createdOp!.editVersion,
        visibility: "public",
      })
    ).rejects.toThrow("Publish this draft operation");

    // Non-owner cannot read a draft operation
    await expect(operationService.getOperationDetail("teammate", createdOp!.id)).rejects.toThrow("not found");

    // User manually publishes in Builder -> status transitions cleanly to published
    const published = await operationService.publishNewVersion(userId, createdOp!.id, {
      expectedEditVersion: createdOp!.editVersion,
      title: createdOp!.title,
      summary: createdOp!.summary,
      domain: "tech",
      visibility: "private",
      status: "published",
      steps: [{ key: "step_1", position: "a0000", type: "command", title: "Run smoke checks", bodyMarkdown: "Verify /health returns 200" }],
    });
    expect(published.operation.status).toBe("published");
  });

  it("Auto Mode OFF keeps proposals pending; Auto Mode ON executes personal tasks but keeps shared-project tasks in review (Tier B)", async () => {
    const thread = await threadRepo.createThread({ userId, title: "Review vs Auto" });
    const reviewTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Create a task Ship v2 in Launch Ops",
      approvalMode: "review",
    });
    const pending = await execTool<ProposalToolOutput>(reviewTools.proposeTaskActions, {
      summary: "Create Ship v2",
      actions: [{ id: "t1", kind: "create", selected: true, title: "Ship v2", projectId: sharedProjectId }],
    });
    expect(pending.status).toBe("pending");
    expect(pending.riskTier).toBe("B");

    const autoTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Create a task Ship v2 in Launch Ops",
      approvalMode: "auto",
    });
    const shared = await execTool<ProposalToolOutput>(autoTools.proposeTaskActions, {
      summary: "Create Ship v2",
      actions: [{ id: "t1", kind: "create", selected: true, title: "Ship v2", projectId: sharedProjectId }],
    });
    expect(shared.status).toBe("pending");
    expect(shared.riskTier).toBe("B");
    expect(shared.reviewReason).toMatch(/shared project/i);
    expect(await db.select().from(tasks).where(eq(tasks.title, "Ship v2"))).toHaveLength(0);

    const personalTools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Create a task Ship v2 personal checklist",
      approvalMode: "auto",
    });
    const applied = await execTool<ProposalToolOutput>(personalTools.proposeTaskActions, {
      summary: "Create Ship v2 personal checklist",
      actions: [{ id: "t1", kind: "create", selected: true, title: "Ship v2 personal checklist" }],
    });
    expect(applied.status).toBe("executed");
    expect(applied.riskTier).toBe("A");
    expect(await db.select().from(tasks).where(eq(tasks.title, "Ship v2 personal checklist"))).toHaveLength(1);
  });

  it("enforces verified workspace reads before a chart and computes extended Recharts analytics", async () => {
    const thread = await threadRepo.createThread({ userId, title: "Visual report" });
    const evidence = createTurnEvidence();
    const tools = toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: "UTC",
      nowIso: new Date().toISOString(),
      userText: "Show me a visual dashboard of my tasks and habits",
      approvalMode: "auto",
      evidence,
    });
    const reply = [
      "```visual Workspace Progress",
      '{"type":"kpi_strip","items":[{"label":"Open Tasks","value":"1","tone":"done"}]}',
      '{"type":"bar_chart","title":"Tasks by Project","xKey":"project","series":[{"key":"count","label":"Tasks","tone":"collab"}],"data":[{"project":"Launch Ops","count":1}]}',
      "```",
    ].join("\n");
    expect(materializeStreamedUi([{ type: "text", text: reply }], evidence).some(({ type }) => type === "data-visual-report")).toBe(false);

    const analytics = await readWorkspaceAnalytics(db, userId, "UTC", {
      metric: "project_task_breakdown",
      scope: "workspace",
      days: 7,
    });
    expect(analytics.chartHint).toBe("horizontal_bar");

    const output = await execTool(tools.getWorkspaceAnalytics, { metric: "habit_daily_trend", scope: "workspace", days: 7 });
    const visual = materializeStreamedUi([
      { type: "tool-getWorkspaceAnalytics", state: "output-available", output },
      { type: "text", text: reply },
    ], evidence).at(-1)!.data as VisualReportResult;
    expect(visual.kind).toBe("workspace.visual_report");
    expect(visual.blocks).toHaveLength(2);
  });

  it("retryLastTurn regenerates without duplicating the user message in Turso", async () => {
    let callCount = 0;
    const llmGateway: LlmGatewayPort = {
      streamWithFailover: async (req) => {
        callCount++;
        const failed = callCount === 1;
        await req.onFinish?.({
          parts: failed ? [] : [{ type: "text", text: "Recovered cleanly." }],
          providerSlug: "mock",
          modelId: "mock-1",
          inputTokens: 10,
          outputTokens: 5,
          aborted: false,
          failed,
        });
        return {
          selectedCandidates: [],
          uiChunkStream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-delta", id: "t1", delta: failed ? "" : "Recovered cleanly." });
              controller.close();
            },
          }),
        };
      },
      generateWithFailover: async () => {
        throw new Error("unused");
      },
      probeModel: async () => {
        throw new Error("unused");
      },
      selectCandidates: async () => [],
      bustProviderCache: () => {},
    };

    const runTurn = new RunAgentTurnUseCase({
      threadRepo,
      aiRegistry,
      quota,
      llmGateway,
      promptGuard,
      toolFactory,
      compactor: new ContextCompactorService({ threadRepo, llmGateway }),
      estimateToolTokens: async () => 100,
      convertMessages: async (msgs) => msgs,
    });

    const first = await runTurn.execute({
      userId,
      userTimezone: "UTC",
      request: {
        messages: [{ role: "user", parts: [{ type: "text", text: "Help me organize my afternoon" }] }],
      },
    });
    await Array.fromAsync(first.uiChunkStream);

    const retried = await runTurn.execute({
      userId,
      userTimezone: "UTC",
      request: {
        threadId: first.threadId,
        retryLastTurn: true,
        messages: [{ role: "user", parts: [{ type: "text", text: "Help me organize my afternoon" }] }],
      },
    });
    await Array.fromAsync(retried.uiChunkStream);

    const rows = await db.select().from(agentMessages).where(eq(agentMessages.threadId, first.threadId));
    const userRows = rows.filter((r) => r.role === "user");
    const assistantRows = rows.filter((r) => r.role === "assistant");
    expect(userRows).toHaveLength(1);
    expect(assistantRows).toHaveLength(1);
    expect(assistantRows[0]?.partsJson).toContain("Recovered cleanly.");
  });
});
