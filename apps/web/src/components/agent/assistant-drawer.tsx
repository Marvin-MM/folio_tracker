"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { UIMessage } from "ai";
import {
  ArrowUp,
  History,
  Loader2,
  MessageSquarePlus,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  AgentProposalPayloadSchema,
  ProposalToolOutputSchema,
  type AgentProposalPayload,
} from "@repo/contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { HabitCheckInCard } from "./cards/habit-check-in-card";
import { HabitRolloverDiffCard } from "./cards/habit-rollover-diff-card";
import { OperationDraftCard } from "./cards/operation-draft-card";
import { TaskAndNoteProposalCard } from "./cards/task-and-note-proposal-card";
import { getPageAwareSuggestions } from "./page-suggestions";
import { StagedChangesBanner } from "./staged-changes-banner";
import {
  useAgentChat,
  type ClientProposalRuntimeState,
} from "./use-agent-chat";

export interface AssistantDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly userId: string;
  readonly timezone: string;
}

const TOOL_LABELS: Record<string, string> = {
  ui_snapshot: "Reading visible page controls",
  ui_query: "Inspecting page options",
  ui_act: "Updating visible controls",
  getWorkspaceSnapshot: "Reading workspace overview",
  getTasks: "Checking tasks",
  getHabitsForDate: "Loading today's habits",
  getHabitMonthSummary: "Reading monthly habit history",
  semanticSearchWorkspace: "Searching notes & operations",
  getOperationDetails: "Inspecting operation blueprint",
  researchOperationTopic: "Researching web sources",
  proposeTaskActions: "Preparing task proposal",
  proposeNoteCreate: "Drafting note proposal",
  proposeHabitCheckIn: "Preparing habit check-in",
  proposeHabitMonthRollover: "Computing monthly rollover diff",
  proposeOperationDraft: "Drafting private operation",
};

function formatToolLabel(partType: string): string {
  const toolName = partType.startsWith("tool-")
    ? partType.slice("tool-".length)
    : partType;
  return TOOL_LABELS[toolName] ?? `Running ${toolName}`;
}

function renderInlineMarkdown(text: string): React.ReactNode {
  // Pure safe inline formatter for **bold** and `code` (zero dangerouslySetInnerHTML)
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-border bg-background px-1 py-0.5 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return token;
  });
}

export function AssistantDrawer({
  open,
  onClose,
  userId,
  timezone,
}: AssistantDrawerProps) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const {
    messages,
    status,
    error,
    stop,
    sendPrompt,
    activeThreadId,
    threads,
    threadsLoading,
    refreshThreads,
    startNewThread,
    selectThread,
    deleteThread,
    proposalStates,
    executeProposal,
    rejectProposal,
    undoAction,
    pageContext,
    metadata,
  } = useAgentChat({ userId, timezone });

  const isStreaming = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (open) {
      void refreshThreads();
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [open, refreshThreads]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (open && container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages, open]);

  if (!open) {
    return null;
  }

  const suggestions = getPageAwareSuggestions(pageContext, metadata);

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    setDraft("");
    await sendPrompt(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  const renderProposalCard = (
    rawOutput: unknown,
    key: string
  ) => {
    const parsedOutput = ProposalToolOutputSchema.safeParse(rawOutput);
    if (!parsedOutput.success) {
      return null;
    }

    const { proposalId, summary, payload, status: initialStatus } =
      parsedOutput.data;
    const runtimeState: ClientProposalRuntimeState = proposalStates[
      proposalId
    ] ?? {
      status: initialStatus,
      actionLogId: null,
      summary: null,
      createdEntityUrl: null,
      error: null,
    };

    const handleApprove = async (editedPayload: AgentProposalPayload) => {
      const checked = AgentProposalPayloadSchema.safeParse(editedPayload);
      if (!checked.success) return;
      const result = await executeProposal(proposalId, checked.data);
      if (
        result?.createdEntityUrl &&
        checked.data.proposalType === "operation.create_draft"
      ) {
        router.push(result.createdEntityUrl);
      }
    };

    const handleReject = () => {
      void rejectProposal(proposalId);
    };

    const handleUndo = (actionLogId: string) => {
      void undoAction(actionLogId, proposalId);
    };

    if (payload.proposalType === "habit.check_in") {
      return (
        <HabitCheckInCard
          key={key}
          proposalId={proposalId}
          summary={summary}
          initialPayload={payload}
          state={runtimeState}
          onApprove={(edited) => void handleApprove(edited)}
          onReject={handleReject}
          onUndo={handleUndo}
        />
      );
    }

    if (payload.proposalType === "habit.month_rollover") {
      return (
        <HabitRolloverDiffCard
          key={key}
          proposalId={proposalId}
          summary={summary}
          initialPayload={payload}
          state={runtimeState}
          onApprove={(edited) => void handleApprove(edited)}
          onReject={handleReject}
          onUndo={handleUndo}
        />
      );
    }

    if (payload.proposalType === "operation.create_draft") {
      return (
        <OperationDraftCard
          key={key}
          proposalId={proposalId}
          initialPayload={payload}
          state={runtimeState}
          onApprove={(edited) => void handleApprove(edited)}
          onReject={handleReject}
          onUndo={handleUndo}
        />
      );
    }

    if (
      payload.proposalType === "task.actions" ||
      payload.proposalType === "task.create" ||
      payload.proposalType === "note.create"
    ) {
      return (
        <TaskAndNoteProposalCard
          key={key}
          proposalId={proposalId}
          summary={summary}
          initialPayload={payload}
          timezone={timezone}
          state={runtimeState}
          onApprove={(edited) => void handleApprove(edited)}
          onReject={handleReject}
          onUndo={handleUndo}
        />
      );
    }

    return null;
  };

  const renderMessage = (message: UIMessage) => {
    const isUser = message.role === "user";

    return (
      <div
        key={message.id}
        className={cn(
          "flex flex-col gap-2",
          isUser ? "items-end" : "items-stretch"
        )}
      >
        {message.parts.map((rawPart, partIndex) => {
          const part = rawPart as Record<string, unknown>;
          const partType = String(part.type ?? "");
          const key = `${message.id}-${partIndex}`;

          if (partType === "text" && typeof part.text === "string") {
            const text = part.text.trim();
            if (!text) return null;
            return (
              <div
                key={key}
                className={cn(
                  "rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap",
                  isUser
                    ? "max-w-[88%] bg-primary text-primary-foreground"
                    : "border border-border bg-card text-foreground"
                )}
              >
                {isUser ? text : renderInlineMarkdown(text)}
              </div>
            );
          }

          if (partType === "data-status" && part.data && typeof part.data === "object") {
            const msg = String(
              (part.data as Record<string, unknown>).message ?? ""
            );
            if (!msg) return null;
            return (
              <div
                key={key}
                className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
              >
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                <span>{msg}</span>
              </div>
            );
          }

          if (partType.startsWith("tool-")) {
            const state = String(part.state ?? "");
            if (state === "output-available" && part.output) {
              const card = renderProposalCard(part.output, key);
              if (card) return card;
            }

            const isDone = state === "output-available";
            return (
              <div
                key={key}
                className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground"
              >
                {isDone ? (
                  <Wrench className="size-3 text-done" aria-hidden="true" />
                ) : (
                  <Loader2
                    className="size-3 animate-spin text-reminder"
                    aria-hidden="true"
                  />
                )}
                <span>{formatToolLabel(partType)}</span>
              </div>
            );
          }

          return null;
        })}
      </div>
    );
  };

  return (
    <aside
      aria-label="Folio Assistant"
      data-agent-hidden=""
      data-testid="assistant-drawer"
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-background text-foreground shadow-lg sm:w-[420px] lg:static lg:z-auto lg:h-full lg:shrink-0 lg:shadow-none"
    >
      {/* Header */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-primary text-primary-foreground">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
              Folio Assistant
            </h2>
          </div>
          <kbd className="mono-tabular hidden rounded border border-border bg-background px-1 py-0.5 text-[10px] text-muted-foreground sm:inline">
            ⌘J
          </kbd>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={historyOpen ? "secondary" : "ghost"}
            size="icon"
            onClick={() => {
              setHistoryOpen((prev) => !prev);
              if (!historyOpen) void refreshThreads();
            }}
            aria-label="Thread history"
            title="Thread history"
            className="mira-icon-btn text-muted-foreground hover:text-foreground"
          >
            <History className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => {
              setHistoryOpen(false);
              startNewThread();
            }}
            aria-label="New thread"
            title="New thread"
            className="mira-icon-btn text-muted-foreground hover:text-foreground"
          >
            <MessageSquarePlus className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close assistant"
            className="mira-icon-btn text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>
      </header>

      {/* Live UI SDK Staged Changes Banner */}
      <StagedChangesBanner />

      {/* Collapsible Thread History Panel */}
      {historyOpen ? (
        <div className="max-h-56 shrink-0 overflow-y-auto border-b border-border bg-card/70 p-2.5">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Recent Threads
            </span>
            {threadsLoading ? (
              <Loader2 className="size-3 animate-spin text-muted-foreground" />
            ) : null}
          </div>
          {threads.length === 0 ? (
            <p className="px-1 py-2 text-[11px] text-muted-foreground">
              No saved threads yet.
            </p>
          ) : (
            <div className="space-y-1">
              {threads.map((thread) => (
                <div
                  key={thread.id}
                  className={cn(
                    "flex items-center justify-between gap-1 rounded-md border px-2 py-1.5 text-xs",
                    thread.id === activeThreadId
                      ? "border-foreground/30 bg-background font-medium text-foreground"
                      : "border-transparent hover:border-border hover:bg-background/60 text-muted-foreground"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryOpen(false);
                      void selectThread(thread.id);
                    }}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {thread.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteThread(thread.id)}
                    aria-label={`Delete thread ${thread.title}`}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-overdue"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* Conversation Stream or Zero-Token Page-Aware Idle State */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto px-3 py-3"
      >
        {messages.length === 0 ? (
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-foreground">
                {suggestions.headline}
              </p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {suggestions.subtitle}
              </p>
            </div>

            {suggestions.featuredCard ? (
              <div
                data-testid="empty-habits-month-card"
                className="space-y-2.5 rounded-lg border border-border bg-card p-3 text-xs"
              >
                <div className="space-y-1">
                  <p className="font-medium text-foreground">
                    {suggestions.featuredCard.yearMonth} has no tracked habits
                    yet
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {suggestions.featuredCard.previousMonthLabel
                      ? `${suggestions.featuredCard.previousMonthLabel} had ${suggestions.featuredCard.previousMonthHabitCount} habits.`
                      : "Start fresh or roll over from your previous month."}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {metadata.onQuickImportPreviousMonth ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => metadata.onQuickImportPreviousMonth?.()}
                      className="h-8 px-2.5 text-xs"
                    >
                      Import Previous Month
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void sendPrompt(suggestions.featuredCard!.customizePrompt)
                    }
                    className="h-8 border-border bg-background px-2.5 text-xs"
                  >
                    Customize Rollover
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Suggested for {pageContext.viewKind.replace("_", " ")}
              </p>
              <div className="flex flex-col gap-1.5">
                {suggestions.chips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => void sendPrompt(chip.prompt)}
                    className="mira-row flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:border-foreground/30 hover:bg-muted/40"
                  >
                    <span className="truncate">{chip.label}</span>
                    <ArrowUp
                      className="size-3 shrink-0 rotate-45 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map(renderMessage)}
            {isStreaming ? (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                <span>Thinking…</span>
              </div>
            ) : null}
            {error ? (
              <div
                role="alert"
                className="rounded-md border border-overdue/40 bg-overdue/10 px-2.5 py-2 text-[11px] text-overdue"
              >
                {error.message || "Could not complete turn. Please retry."}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Composer Footer */}
      <footer className="shrink-0 border-t border-border bg-card p-2.5">
        <div className="flex items-end gap-1.5 rounded-md border border-input bg-background p-1.5 focus-within:ring-1 focus-within:ring-ring">
          <textarea
            ref={inputRef}
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="Message Folio Assistant"
            placeholder="Ask anything about your tasks, habits, notes, or operations…"
            className="max-h-32 min-h-[38px] flex-1 resize-none bg-transparent px-1.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          {isStreaming ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => stop()}
              aria-label="Stop generating"
              className="h-9 shrink-0 gap-1 border-overdue/40 bg-overdue/10 px-2.5 text-xs text-overdue hover:bg-overdue/15 md:h-8"
            >
              <Square className="size-3 fill-current" aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button
              type="button"
              size="icon"
              disabled={!draft.trim()}
              onClick={() => void handleSubmit()}
              aria-label="Send message"
              className="size-9 shrink-0 md:size-8"
            >
              <ArrowUp className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-[10px] text-muted-foreground">
          Proposals always wait for your approval · Applied changes have 24h
          Undo
        </p>
      </footer>
    </aside>
  );
}
