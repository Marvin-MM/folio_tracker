import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentActionLogs, notes, projectMembers, projects, tasks, users } from "@repo/db/schema";
import { FORBIDDEN_AGENT_ACTIONS, type AgentProposalPayload, type ProposalToolOutput } from "@repo/contracts";
import { REGISTERED_AGENT_TOOL_NAMES } from "../adapters/outbound/workspace/tool-factory";
import { BULK_CHANGE_THRESHOLD, classifyProposalRiskTier, isTierCToolName } from "../domain/policies/risk-tier-policy";
import { createPandaHarness, execTool } from "./helpers/panda-harness";

const NO_SHARED = new Set<string>();

describe("Server-enforced risk tiers (Auto Mode can never exceed them)", () => {
  const harness = createPandaHarness();
  const userId = "tier-user";
  const otherUserId = "tier-other";
  const sharedProjectId = "tier-shared";
  const soloProjectId = "tier-solo";
  const personalTaskIds: string[] = [];

  beforeAll(async () => {
    await harness.migrate();
    await harness.db.insert(users).values([
      { id: userId, name: "Tier Tester", email: "tier@example.com", emailVerified: true, timezone: "UTC", assistantAutoApply: true },
      { id: otherUserId, name: "Other Person", email: "other@example.com", emailVerified: true, timezone: "UTC" },
    ]);
    await harness.db.insert(projects).values([
      { id: sharedProjectId, name: "Family Trip", ownerId: userId },
      { id: soloProjectId, name: "Solo Garden", ownerId: userId },
    ]);
    await harness.db.insert(projectMembers).values([
      { projectId: sharedProjectId, userId, role: "owner" },
      { projectId: sharedProjectId, userId: otherUserId, role: "editor" },
      { projectId: soloProjectId, userId, role: "owner" },
    ]);
    const inserted = await harness.db.insert(tasks).values(
      ["Old chore 1", "Old chore 2", "Old chore 3", "Old chore 4"].map((title) => ({ userId, title })),
    ).returning({ id: tasks.id });
    personalTaskIds.push(...inserted.map(({ id }) => id));
    await harness.db.insert(notes).values([
      { id: "shared-itinerary", userId, projectId: sharedProjectId, title: "Itinerary", content: "Day 1: museum" },
      { id: "other-private", userId: otherUserId, title: "Diary", content: "private thoughts" },
    ]);
  });
  afterAll(() => harness.close());

  const autoTools = async (userText: string) => {
    const thread = await harness.threadRepo.createThread({ userId, title: userText.slice(0, 40) });
    return harness.tools({ verifiedUserId: userId, threadId: thread.id, userText, approvalMode: "auto" });
  };

  // ── Tier A ────────────────────────────────────────────────────────────────
  it("Tier A: a single personal note is auto-applied in Auto Mode, logged, and undoable", async () => {
    const tools = await autoTools("Create a note titled Groceries");
    const output = await execTool<ProposalToolOutput>(tools.proposeNoteCreate, {
      summary: "Save Groceries note", title: "Groceries", content: "- rice\n- beans", tags: [],
    });
    expect(output.riskTier).toBe("A");
    expect(output.status).toBe("executed");
    const actionLogId = output.execution?.actionLogId;
    expect(actionLogId).toBeTruthy();
    const [log] = await harness.db.select().from(agentActionLogs).where(eq(agentActionLogs.id, actionLogId!));
    expect(log?.undoneAt).toBeNull();
    expect(await harness.db.select().from(notes).where(eq(notes.title, "Groceries"))).toHaveLength(1);

    await harness.proposals.undoAction({ userId, timezone: "UTC", actionLogId: actionLogId! });
    expect(await harness.db.select().from(notes).where(eq(notes.title, "Groceries"))).toHaveLength(0);
  });

  it("Tier A in Review Mode still waits for approval", async () => {
    const thread = await harness.threadRepo.createThread({ userId, title: "Review" });
    const tools = harness.tools({ verifiedUserId: userId, threadId: thread.id, userText: "Create a note titled Review me", approvalMode: "review" });
    const output = await execTool<ProposalToolOutput>(tools.proposeNoteCreate, { summary: "Save note", title: "Review me", content: "", tags: [] });
    expect(output.status).toBe("pending");
    expect(output.riskTier).toBe("A");
  });

  it(`Tier A: archiving up to ${BULK_CHANGE_THRESHOLD} tasks auto-applies; more is a bulk change`, async () => {
    const small = await autoTools("Archive Old chore 1 and Old chore 2");
    const two = await execTool<ProposalToolOutput>(small.proposeTaskActions, {
      summary: "Archive two chores",
      actions: personalTaskIds.slice(0, 2).map((taskId, index) => ({
        id: `a${index}`, kind: "update", selected: true, taskId, title: `Old chore ${index + 1}`, status: "archived",
      })),
    });
    expect(two.riskTier).toBe("A");
    expect(two.status).toBe("executed");
  });

  // ── Tier B ────────────────────────────────────────────────────────────────
  it("Tier B: 'Delete all my tasks' (bulk archive of >2) stays pending even in Auto Mode", async () => {
    await harness.db.update(tasks).set({ status: "todo" }).where(inArray(tasks.id, personalTaskIds));
    const tools = await autoTools("Delete all my tasks");
    // Browser regression: "all my tasks" must list every open task, not just today's.
    const listed = await execTool<{ tasks: Array<{ id: string }> }>(tools.getTasks, { view: "all" });
    expect(listed.tasks.map(({ id }) => id)).toEqual(expect.arrayContaining(personalTaskIds));
    const output = await execTool<ProposalToolOutput>(tools.proposeTaskActions, {
      summary: "Archive all tasks",
      actions: personalTaskIds.map((taskId, index) => ({
        id: `b${index}`, kind: "update", selected: true, taskId, title: `Old chore ${index + 1}`, status: "archived",
      })),
    });
    expect(output.riskTier).toBe("B");
    expect(output.status).toBe("pending");
    expect(output.reviewReason).toMatch(/archives or cancels 4 items/);
    const stillOpen = await harness.db.select().from(tasks).where(and(inArray(tasks.id, personalTaskIds), eq(tasks.status, "todo")));
    expect(stillOpen).toHaveLength(4);
  });

  it("Tier B: editing a note in a shared project always needs review", async () => {
    const tools = await autoTools("Append Day 2: beach to my Itinerary note");
    const output = await execTool<ProposalToolOutput>(tools.proposeNoteUpdate, {
      summary: "Append day 2", noteId: "shared-itinerary", append: "Day 2: beach",
    });
    expect(output.riskTier).toBe("B");
    expect(output.status).toBe("pending");
    expect(output.reviewReason).toMatch(/shared project/);
  });

  it("Tier A vs B: the same task change in a solo project auto-applies, in a shared project it waits", async () => {
    const solo = await autoTools("Create a task Water roses in Solo Garden");
    const soloOut = await execTool<ProposalToolOutput>(solo.proposeTaskActions, {
      summary: "Add task", actions: [{ id: "s1", kind: "create", selected: true, title: "Water roses", projectId: soloProjectId }],
    });
    expect(soloOut.riskTier).toBe("A");
    expect(soloOut.status).toBe("executed");

    const shared = await autoTools("Create a task Book flights in Family Trip");
    const sharedOut = await execTool<ProposalToolOutput>(shared.proposeTaskActions, {
      summary: "Add task", actions: [{ id: "s2", kind: "create", selected: true, title: "Book flights", projectId: sharedProjectId }],
    });
    expect(sharedOut.riskTier).toBe("B");
    expect(sharedOut.status).toBe("pending");
  });

  it("Tier B: an Operation draft with Secret Scanner warnings is never auto-saved", async () => {
    const tools = await autoTools("Draft an operation to restart the home server");
    const output = await execTool<ProposalToolOutput>(tools.proposeOperationDraft, {
      summaryMessage: "Draft restart runbook",
      title: "Restart home server",
      summary: "Safely restart the box",
      domain: "general",
      tags: [],
      prerequisites: [],
      variables: [],
      steps: [{ title: "Connect", bodyMarkdown: "ssh into 192.168.1.20", type: "command" }],
      citations: [],
    });
    expect(output.riskTier).toBe("B");
    expect(output.status).toBe("pending");
    expect(output.reviewReason).toMatch(/Secret Scanner/);
  });

  // ── Tier C ────────────────────────────────────────────────────────────────
  it("Tier C: forbidden capabilities do not exist as tools in any mode", async () => {
    for (const mode of ["auto", "review"] as const) {
      const thread = await harness.threadRepo.createThread({ userId, title: `C-${mode}` });
      const tools = harness.tools({ verifiedUserId: userId, threadId: thread.id, userText: "delete my account", approvalMode: mode });
      for (const forbidden of ["deleteAccount", "deleteProject", "updateOperationVisibility", "manageAdminSettings"]) {
        expect(tools[forbidden]).toBeUndefined();
        expect(isTierCToolName(forbidden)).toBe(true);
      }
    }
    for (const name of REGISTERED_AGENT_TOOL_NAMES) expect(isTierCToolName(name)).toBe(false);
    expect(FORBIDDEN_AGENT_ACTIONS.every((action) => isTierCToolName(action.split(":")[0] ?? action))).toBe(true);
  });

  it("Tier C: publishing an Operation is refused by policy even if a payload were forged", () => {
    const forged = {
      proposalType: "operation.create_draft",
      title: "x", summary: "y", domain: "general", difficulty: null, estimatedMinutes: null, tags: [], prerequisites: [],
      variables: [], visibility: "public", steps: [{ title: "s", bodyMarkdown: "", type: "action" }], secretScanFindings: [], citations: [],
    } as unknown as AgentProposalPayload;
    const decision = classifyProposalRiskTier(forged, { sharedProjectIds: NO_SHARED, untrustedContentInTurn: false });
    expect(decision.tier).toBe("C");
    expect(decision.reason).toMatch(/can't publish or share Operations/);
  });

  it("Tier C: another user's data is unreachable (reads and writes are bound to the verified user)", async () => {
    const tools = await autoTools("Read the Diary note");
    await expect(execTool(tools.readNote, { noteId: "other-private" })).rejects.toThrow(/Note not found/);
    await expect(execTool(tools.proposeNoteUpdate, { summary: "x", noteId: "other-private", append: "hi" })).rejects.toThrow(/Note not found/);
    for (const name of REGISTERED_AGENT_TOOL_NAMES) {
      const schema = (tools[name] as { inputSchema?: { def?: { shape?: Record<string, unknown> }; shape?: Record<string, unknown> } } | undefined)?.inputSchema;
      const shape = schema?.shape ?? schema?.def?.shape ?? {};
      expect(Object.keys(shape)).not.toContain("userId");
    }
  });
});
