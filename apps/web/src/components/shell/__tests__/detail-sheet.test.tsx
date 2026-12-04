// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NoteRecord, ReminderRecord } from "@repo/db/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";
import { DetailSheet } from "../detail-sheet";
import { syncNoteQuickPin } from "../detail-sheet-context";

const { cancelReminder, invalidate, saveNote } = vi.hoisted(() => ({
  cancelReminder: vi.fn(),
  invalidate: vi.fn(async () => {}),
  saveNote: vi.fn(),
}));

vi.mock("@/actions/habits", () => ({
  archiveHabitAction: vi.fn(),
  deleteHabitAction: vi.fn(),
  promoteTaskToHabitAction: vi.fn(),
  updateHabitAction: vi.fn(),
}));
vi.mock("@/actions/notes", () => ({ deleteNoteAction: vi.fn(), updateNoteAction: saveNote }));
vi.mock("@/actions/reminders", () => ({ cancelReminderAction: cancelReminder, snoozeReminderAction: vi.fn() }));
vi.mock("@/actions/tasks", () => ({ deleteTaskAction: vi.fn(), updateTaskAction: vi.fn() }));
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

function openNote(record = note, reminders: ReminderRecord[] = []) {
  useWorkspaceUIStore.getState().openDetail({
    kind: "note",
    data: { note: record, reminders, tags: [], projectName: null, projectColorToken: null },
  });
}

beforeEach(() => {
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
