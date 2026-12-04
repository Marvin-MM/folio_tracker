"use client";

import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import type { NoteWithReminders } from "@repo/core/dal/note-repository";
import type { ProjectMemberWithUser } from "@repo/core/dal/project-repository";
import type { EnrichedReminderItem } from "@repo/core/dal/reminder-repository";
import type { TaskWithReminders } from "@repo/core/dal/task-repository";
import type { SidebarProjectItem } from "@repo/core/dal/workspace-repository";
import type { HabitRecord, NoteRecord, TaskRecord } from "@repo/db/schema";
import type { HabitRowSummary } from "@repo/core/domain/habit-analytics";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";

export type DetailSheetItem =
  | {
      kind: "task";
      data: TaskWithReminders;
      formRevision?: number;
      readOnly?: boolean;
      projectMembers?: ProjectMemberWithUser[];
    }
  | {
      kind: "note";
      data: NoteWithReminders;
      formRevision?: number;
      readOnly?: boolean;
    }
  | { kind: "reminder"; data: EnrichedReminderItem }
  | {
      kind: "habit";
      data: {
        habit: HabitRecord;
        summary: HabitRowSummary | null;
        projects: SidebarProjectItem[];
      };
    };

export interface DetailSheetContextValue {
  activeItem: DetailSheetItem | null;
  detailSession: number;
  isOpen: boolean;
  openDetail: (item: DetailSheetItem) => void;
  updateActiveDetail: (
    updater: (prev: DetailSheetItem | null) => DetailSheetItem | null,
    expectedSession?: number
  ) => void;
  closeDetail: () => void;
}

/**
 * Keyboard Escape listener for the global right-hand Detail Sheet.
 * State itself lives in Zustand (`useWorkspaceUIStore`) so opening/editing
 * the inspector never re-renders the sidebar or main shell chrome.
 */
export function DetailSheetProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const hasActiveDetail = useWorkspaceUIStore(
    (state) => state.activeDetail !== null
  );

  useEffect(() => {
    if (!hasActiveDetail) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // Yield to nested Radix popovers, selects, menus, or dialogs
      if (
        document.querySelector(
          "[data-radix-popper-content-wrapper], [role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']"
        )
      ) {
        return;
      }
      useWorkspaceUIStore.getState().closeDetail();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hasActiveDetail]);

  return <>{children}</>;
}

export function useDetailSheet(): DetailSheetContextValue {
  return useWorkspaceUIStore(
    useShallow((state) => ({
      activeItem: state.activeDetail,
      detailSession: state.detailSession,
      isOpen: state.activeDetail !== null,
      openDetail: state.openDetail,
      updateActiveDetail: state.updateActiveDetail,
      closeDetail: state.closeDetail,
    }))
  );
}

export function sameTaskFormFields(current: TaskRecord, next: TaskRecord, ignoreStatus = false) {
  return next.title === current.title && next.description === current.description && next.dueAt === current.dueAt &&
    next.priority === current.priority && next.projectId === current.projectId && next.assigneeId === current.assigneeId &&
    (ignoreStatus || next.status === current.status);
}

export function syncTaskQuickAction(task: TaskRecord, change: "status" | "position") {
  useWorkspaceUIStore.getState().updateActiveDetail((item) => {
    if (item?.kind !== "task" || item.data.task.id !== task.id) return item;
    const current = item.data.task;
    if (task.updatedAt <= current.updatedAt || !sameTaskFormFields(current, task, change === "status")) return item;
    const reminders = change === "status" && task.status === "done"
      ? item.data.reminders.filter(({ status }) => !["scheduled", "pending_far", "snoozed"].includes(status))
      : item.data.reminders;
    return { ...item, formRevision: item.formRevision ?? current.updatedAt, data: { ...item.data, task, reminders } };
  });
}

export function syncNoteQuickPin(note: NoteRecord) {
  useWorkspaceUIStore.getState().updateActiveDetail((item) => {
    if (item?.kind !== "note" || item.data.note.id !== note.id) return item;
    const current = item.data.note;
    if (note.updatedAt <= current.updatedAt || note.title !== current.title ||
      note.content !== current.content || note.tagsJson !== current.tagsJson || note.projectId !== current.projectId) return item;
    return { ...item, formRevision: item.formRevision ?? current.updatedAt, data: { ...item.data, note } };
  });
}
