// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NoteRecord, ReminderRecord, TaskRecord } from "@repo/db/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";
import { DetailSheet } from "../detail-sheet";
import { syncNoteQuickPin, syncTaskQuickAction } from "../detail-sheet-context";

const { cancelReminder, snoozeReminder, invalidate, promoteTask, saveNote, saveTask } = vi.hoisted(() => ({
  cancelReminder: vi.fn(),
  snoozeReminder: vi.fn(),
  invalidate: vi.fn(async () => {}),
  promoteTask: vi.fn(),
  saveNote: vi.fn(),
  saveTask: vi.fn(),
}));

vi.mock("@/actions/habits", () => ({
  archiveHabitAction: vi.fn(),
  deleteHabitAction: vi.fn(),
  promoteTaskToHabitAction: promoteTask,
  updateHabitAction: vi.fn(),
}));
vi.mock("@/actions/notes", () => ({ deleteNoteAction: vi.fn(), updateNoteAction: saveNote }));
vi.mock("@/actions/reminders", () => ({ cancelReminderAction: cancelReminder, snoozeReminderAction: snoozeReminder }));
vi.mock("@/actions/tasks", () => ({ deleteTaskAction: vi.fn(), updateTaskAction: saveTask }));
vi.mock("@/components/capture/add-reminder-popover", () => ({ AddReminderPopover: () => null }));
vi.mock("@/hooks/use-workspace-queries", () => ({ useInvalidateWorkspace: () => invalidate }));

const note: NoteRecord = {
  id: "note-1",
  userId: "user-1",
  projectId: null,
  title: "Original title",
  content: "Original markdown",
  tagsJson: "[]",
  isPinned: false,
  createdAt: 1,
  updatedAt: 1,
};

const reminder: ReminderRecord = {
  id: "reminder-1",
  userId: note.userId,
  taskId: null,
  noteId: note.id,
  remindAt: Date.UTC(2026, 11, 4, 10),
  timezone: "UTC",
  status: "scheduled",
  version: 1,
  dispatchedAt: null,
  sentAt: null,
  createdAt: 1,
  updatedAt: 1,
};

const task: TaskRecord = {
  id: "task-1",
  userId: note.userId,
  projectId: null,
  assigneeId: null,
  habitId: null,
  habitDateKey: null,
  operationId: null,
  operationRunId: null,
  title: "Original task",
  description: null,
  status: "todo",
  priority: "none",
  dueAt: null,
  position: "a0",
  completedAt: null,
  createdAt: 1,
  updatedAt: 1,
};

function openTask(record = task, reminders: ReminderRecord[] = []) {
  useWorkspaceUIStore.getState().openDetail({
    kind: "task",
    data: { task: record, reminders, projectName: null, projectColorToken: null },
  });
}

function openNote(record = note, reminders: ReminderRecord[] = []) {
  useWorkspaceUIStore.getState().openDetail({
    kind: "note",
    data: { note: record, reminders, tags: [], projectName: null, projectColorToken: null },
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  useWorkspaceUIStore.getState().resetSessionState();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("DetailSheet note editor", () => {
  it("keeps dirty text through a list pin and reminder cancellation", async () => {
    const user = userEvent.setup();
    const pinned = { ...note, isPinned: true, updatedAt: 2 };
    const saved = { ...pinned, title: "Draft title", content: "Draft markdown", updatedAt: 3 };
    cancelReminder.mockResolvedValueOnce({ ok: true });
    saveNote.mockResolvedValueOnce({ ok: true, data: saved });

    openNote(note, [reminder]);
    render(<DetailSheet timezone="UTC" />);
    const title = screen.getByRole<HTMLInputElement>("textbox", { name: "Note title" });
    const content = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Markdown content" });
    await user.clear(title);
    await user.type(title, saved.title);
    await user.clear(content);
    await user.type(content, saved.content);
    await user.click(screen.getByRole("button", { name: "Pin note" }));
    await user.click(screen.getByRole("button", { name: "Unpin note" }));

    act(() => syncNoteQuickPin(pinned));
    expect(screen.getByRole("button", { name: "Unpin note" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByText("Reminders (0)");
    expect(cancelReminder).toHaveBeenCalledWith({ reminderId: reminder.id, expectedVersion: reminder.version });
    expect(screen.getByRole("textbox", { name: "Note title" })).toBe(title);
    expect(title.value).toBe(saved.title);
    expect(content.value).toBe(saved.content);

    await user.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(useWorkspaceUIStore.getState().activeDetail?.data).toMatchObject({ note: saved, reminders: [] }));
    expect(saveNote).toHaveBeenCalledWith({
      noteId: note.id,
      expectedUpdatedAt: pinned.updatedAt,
      title: saved.title,
      content: saved.content,
      tags: [],
    });
  });

  it("does not apply a previous save response after reopening the same note", async () => {
    const user = userEvent.setup();
    let resolveSave!: (result: { ok: true; data: NoteRecord }) => void;
    saveNote.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    openNote();
    render(<DetailSheet timezone="UTC" />);

    await user.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(saveNote).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Close detail sheet" }));
    act(() => openNote());
    const title = screen.getByRole<HTMLInputElement>("textbox", { name: "Note title" });
    await user.clear(title);
    await user.type(title, "New session draft");

    await act(async () => resolveSave({ ok: true, data: { ...note, title: "Previous save", updatedAt: 2 } }));
    expect(screen.getByRole("textbox", { name: "Note title" })).toBe(title);
    expect(title.value).toBe("New session draft");
    expect(useWorkspaceUIStore.getState().activeDetail?.data).toMatchObject({ note });
  });
});

describe("DetailSheet task editor", () => {
  it("keeps a dirty draft through a task status sync, habit promotion, and reminder snooze", async () => {
    const user = userEvent.setup();
    const scheduled = { ...reminder, taskId: task.id, noteId: null };
    const started = { ...task, status: "in_progress" as const, updatedAt: 2 };
    const promoted = { ...started, habitId: "habit-1", habitDateKey: "2026-12-04", updatedAt: 3 };
    const snoozed = { ...scheduled, remindAt: scheduled.remindAt + 900_000, version: 2 };
    promoteTask.mockResolvedValueOnce({ ok: true, data: { task: promoted, habit: { title: task.title } } });
    snoozeReminder.mockResolvedValueOnce({ ok: true, data: snoozed });

    openTask(task, [scheduled]);
    render(<DetailSheet timezone="UTC" />);
    const description = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Description" });
    await user.type(description, "Keep this draft");
    await act(async () => syncTaskQuickAction(started, "status"));
    await user.click(screen.getByRole("button", { name: "Track as Habit" }));
    await user.click(screen.getByRole("button", { name: "+15m" }));

    await waitFor(() => expect(useWorkspaceUIStore.getState().activeDetail?.data).toMatchObject({
      task: promoted, reminders: [snoozed],
    }));
    expect(screen.getByRole("textbox", { name: "Description" })).toBe(description);
    expect(description.value).toBe("Keep this draft");
  });

  it("keeps active reminders when saving text on an already completed task", async () => {
    const user = userEvent.setup();
    const completed = { ...task, status: "done" as const, completedAt: 2, updatedAt: 2 };
    const scheduled = { ...reminder, taskId: task.id, noteId: null };
    const saved = { ...completed, description: "Draft context", updatedAt: 3 };
    saveTask.mockResolvedValueOnce({ ok: true, data: saved });
    openTask(completed, [scheduled]);
    render(<DetailSheet timezone="UTC" />);
    await user.type(screen.getByRole("textbox", { name: "Description" }), saved.description);
    await user.click(screen.getByRole("button", { name: "Save task" }));

    await waitFor(() => expect(useWorkspaceUIStore.getState().activeDetail?.data).toMatchObject({
      task: saved, reminders: [scheduled],
    }));
    expect(saveTask.mock.calls[0]?.[0]).not.toHaveProperty("status");
    expect(screen.getByText("Reminders (1)")).toBeDefined();
  });

  it("lets the user explicitly keep a draft status after an inline status change", async () => {
    const user = userEvent.setup();
    const completed = { ...task, status: "done" as const, completedAt: 2, updatedAt: 2 };
    const saved = { ...task, status: "in_progress" as const, updatedAt: 3 };
    saveTask.mockResolvedValueOnce({ ok: true, data: saved });
    openTask();
    render(<DetailSheet timezone="UTC" />);

    const status = screen.getByRole("combobox", { name: "Status" });
    status.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: "In progress" });
    await user.keyboard("{ArrowDown}{Enter}");
    await act(async () => syncTaskQuickAction(completed, "status"));

    expect(screen.getByRole("status").textContent).toContain("The current status is Done");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save task" });
    expect(save.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Keep In progress" }));
    await user.click(save);
    await waitFor(() => expect(saveTask).toHaveBeenCalledWith(expect.objectContaining({
      expectedUpdatedAt: completed.updatedAt,
      status: saved.status,
    })));
  });
});
