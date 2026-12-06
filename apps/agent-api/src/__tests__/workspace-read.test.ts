import { migrate } from "drizzle-orm/libsql/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceReadInputSchema, WorkspaceReadResultSchema, type WorkspaceReadInput } from "@repo/contracts";
import { createDbConnection } from "@repo/db";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { notes, projectMembers, projects, reminders, tasks, users } from "@repo/db/schema";
import { readWorkspace } from "../adapters/outbound/workspace/workspace-read";
import { parseWorkspaceAnalyticsQuestion, parseWorkspaceInventoryQuestion } from "../domain/policies/workspace-read-policy";

const conn = createDbConnection({ url: ":memory:" });
const time = Date.parse("2026-12-05T21:30:00Z");
const read = async (overrides: Partial<WorkspaceReadInput>, person = "alice", activeProjectId?: string) =>
  WorkspaceReadResultSchema.parse(await readWorkspace(conn.db, person, "Africa/Kampala",
    WorkspaceReadInputSchema.parse({ entities: ["projects"], ...overrides }), activeProjectId));

beforeAll(async () => {
  await conn.pragmasReady;
  await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
  await conn.db.insert(users).values(["alice", "bob", "outsider"].map((id) => ({
    id, name: id, email: `${id}@fixture.test`,
  })));
  await conn.db.insert(projects).values([
    { id: "p-alice", ownerId: "alice", name: "Atlas" },
    { id: "p-shared", ownerId: "bob", name: "Marigold" },
    { id: "p-secret", ownerId: "bob", name: "Secret project" },
    { id: "p-archive", ownerId: "alice", name: "Old sprint", isArchived: true },
  ]);
  await conn.db.insert(projectMembers).values([
    { projectId: "p-alice", userId: "alice", role: "owner" },
    { projectId: "p-shared", userId: "bob", role: "owner" },
    { projectId: "p-shared", userId: "alice", role: "viewer" },
    { projectId: "p-secret", userId: "bob", role: "owner" },
    { projectId: "p-archive", userId: "alice", role: "owner" },
  ]);
  await conn.db.insert(tasks).values([
    { id: "t-alice", userId: "alice", title: "Personal task", dueAt: time },
    { id: "t-shared", userId: "bob", projectId: "p-shared", title: "Shared task", status: "done", completedAt: time },
    { id: "t-secret", userId: "bob", projectId: "p-secret", title: "Hidden project task" },
    { id: "t-bob", userId: "bob", title: "Hidden personal task" },
    { id: "t-archive", userId: "alice", projectId: "p-archive", title: "Archived project task" },
  ]);
  await conn.db.insert(notes).values([
    { id: "n-shared", userId: "bob", projectId: "p-shared", title: "Meeting", content: "Large text stays out of inventory queries.", createdAt: time },
    { id: "n-alice", userId: "alice", title: "Personal note", content: "Notes", createdAt: Date.parse("2026-12-04T12:00:00Z") },
  ]);
  await conn.db.insert(reminders).values([
    { id: "r-alice", userId: "alice", taskId: "t-alice", timezone: "Africa/Kampala", remindAt: time, status: "scheduled" },
    { id: "r-shared", userId: "alice", noteId: "n-shared", timezone: "Africa/Kampala", remindAt: time, status: "scheduled" },
    { id: "r-bob", userId: "bob", noteId: "n-shared", timezone: "Africa/Kampala", remindAt: time, status: "scheduled" },
    { id: "r-no-access", userId: "alice", taskId: "t-secret", timezone: "Africa/Kampala", remindAt: time, status: "scheduled" },
    { id: "r-sent", userId: "alice", taskId: "t-alice", timezone: "Africa/Kampala", remindAt: time, status: "sent" },
    { id: "r-archive", userId: "alice", taskId: "t-archive", timezone: "Africa/Kampala", remindAt: time, status: "sent" },
  ]);
});

describe("parseWorkspaceAnalyticsQuestion", () => {
  it.each([
    ["Show me a chart of task status", { metric: "task_status", scope: "workspace" }],
    ["Show me a chart of task status in this project", { metric: "task_status", scope: "project", projectName: undefined }],
    ["In the Marigold project, chart task completions over the last 7 days", { metric: "task_completion", scope: "project", projectName: "Marigold", days: 7 }],
    ["Show the workspace dashboard", { metric: "overview", scope: "workspace" }],
  ])("grounds %s without a model call", (question, expected) => {
    expect(parseWorkspaceAnalyticsQuestion(question)).toMatchObject(expected);
  });

  it("keeps mixed requests and unsupported periods available to the planner", () => {
    expect(parseWorkspaceAnalyticsQuestion("Chart task status and then create a task")).toBeNull();
    expect(parseWorkspaceAnalyticsQuestion("Chart task completions over the last 90 days")).toBeNull();
  });
});

afterAll(() => conn.client.close());

describe("readWorkspace", () => {
  it("counts owned and viewer projects independently of result size and excludes archived projects by default", async () => {
    expect((await read({ mode: "count" })).sections[0]).toMatchObject({ total: 2, rows: [] });
    expect((await read({ limit: 1 })).sections[0]).toMatchObject({ total: 2, hasMore: true });
    expect((await read({ limit: 1, offset: 1 })).sections[0]).toMatchObject({
      total: 2, hasMore: false, rows: [{ title: "Marigold", status: "viewer" }],
    });
    expect((await read({ scope: "owned", mode: "count" })).sections[0]?.total).toBe(1);
    expect((await read({ scope: "joined", mode: "count" })).sections[0]?.total).toBe(1);
    expect((await read({ includeArchived: true, mode: "count" })).sections[0]?.total).toBe(3);
    expect((await read({ mode: "count" }, "outsider")).sections[0]?.total).toBe(0);
  });

  it("uses authorized scopes for relationships and filters reminders by both their owner and their target", async () => {
    const query = await read({ entities: ["tasks", "notes", "reminders"], scope: "project", projectName: "marigold", includeReminderCounts: true });
    expect(query.sections.map(({ entity, total }) => ({ entity, total }))).toEqual([
      { entity: "tasks", total: 1 }, { entity: "notes", total: 1 }, { entity: "reminders", total: 1 },
    ]);
    expect(query.sections[2]?.rows).toEqual([expect.objectContaining({ key: "r-shared", title: "Meeting", target: "note", project: "Marigold" })]);
    expect(query.sections[1]?.rows).toEqual([expect.objectContaining({ title: "Meeting", reminderCount: 1 })]);
    expect(JSON.stringify(query)).not.toContain("Large text");
    expect((await read({ entities: ["reminders"], mode: "by_target" })).sections[0]).toMatchObject({
      total: 2, groups: expect.arrayContaining([{ key: "task", label: "Tasks", count: 1 }, { key: "note", label: "Notes", count: 1 }]),
    });
    expect((await read({ entities: ["reminders"], status: "all" })).sections[0]?.total).toBe(4);
    expect((await read({ entities: ["reminders"], status: "sent", scope: "project", projectName: "Old sprint" })).sections[0]?.rows)
      .toMatchObject([{ title: "Archived project task", project: "Old sprint" }]);
    expect((await read({ entities: ["notes"], mode: "by_project" })).sections[0]?.groups).toEqual(expect.arrayContaining([
      { key: "p-alice", label: "Atlas", count: 0 }, { key: "p-shared", label: "Marigold", count: 1 },
    ]));
    expect((await read({ entities: ["tasks"], withReminders: true, includeReminderCounts: true })).sections[0]?.rows)
      .toMatchObject([{ title: "Personal task", reminderCount: 1 }]);
    await expect(read({ entities: ["tasks"], scope: "project" }, "alice", "p-secret")).rejects.toThrow("No accessible project");
  });

  it("uses local calendar dates for task and note filters and checks membership on every call", async () => {
    const query = await read({ entities: ["tasks", "notes"], from: "2026-12-06", through: "2026-12-06" });
    expect(query.sections.map(({ total }) => total)).toEqual([1, 1]);
    expect((await read({ entities: ["tasks"], from: "2026-12-06", dateField: "completed" })).sections[0]?.rows[0]?.key).toBe("t-shared");
    await conn.db.delete(projectMembers).where(eq(projectMembers.userId, "alice"));
    expect((await read({ entities: ["reminders"] })).sections[0]?.rows.map(({ key }) => key)).toEqual(["r-alice"]);
  });
});

describe("parseWorkspaceInventoryQuestion", () => {
  it.each([
    ["How many projects do I have?", ["projects"], "count"],
    ["List all my projects", ["projects"], "list"],
    ["Which projects am I a member of?", ["projects"], "list"],
    ["How many tasks and notes are there in each project?", ["tasks", "notes"], "by_project"],
    ["How many reminders are attached to tasks vs notes?", ["reminders"], "by_target"],
    ["Could you tell me the total number of projects in my workspace?", ["projects"], "count"],
    ["Which notes have reminders?", ["notes"], "list"],
    ["Which reminders are on my notes?", ["reminders"], "list"],
  ])("routes %s authoritatively", (question, entities, mode) => {
    expect(parseWorkspaceInventoryQuestion(question)).toMatchObject({ entities, mode });
  });

  it("leaves nested edits and narrower questions available to the planner", () => {
    expect(parseWorkspaceInventoryQuestion("List my projects, then make a task and remind me at 10pm")).toBeNull();
    expect(parseWorkspaceInventoryQuestion("Which projects have overdue tasks and notes?")).toBeNull();
  });

  it("keeps named read scope and exact reminder targets for relationship questions", () => {
    expect(parseWorkspaceInventoryQuestion("List the tasks in Blue Cedar Private project.")).toMatchObject({
      entities: ["tasks"], scope: "project", projectName: "Blue Cedar Private", mode: "list",
    });
    expect(parseWorkspaceInventoryQuestion("For the Marigold Collective project, list the notes and say which ones have reminders attached.")).toMatchObject({
      entities: ["notes", "reminders"], mode: "flow", scope: "project", target: "note", includeReminderCounts: true,
    });
    expect(parseWorkspaceInventoryQuestion("Which upcoming reminders?")).toMatchObject({
      entities: ["reminders"], schedule: "upcoming", mode: "list",
    });
  });
});
