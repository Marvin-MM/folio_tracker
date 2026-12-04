"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { UIMessage } from "ai";
import { toast } from "sonner";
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
  type AgentApprovalMode,
} from "@repo/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { AgentSwitch } from "@/components/ui-agent";
import { cn } from "@/lib/utils";
import { HabitCheckInCard } from "./cards/habit-check-in-card";
import { HabitRolloverDiffCard } from "./cards/habit-rollover-diff-card";
import { OperationDraftCard } from "./cards/operation-draft-card";
import { WorkspaceChangeCard } from "./cards/workspace-change-card";
import { TaskAndNoteProposalCard } from "./cards/task-and-note-proposal-card";
import { ProposalCardFooter } from "./cards/proposal-card-footer";
import { getPageAwareSuggestions } from "./page-suggestions";
import { StagedChangesBanner } from "./staged-changes-banner";
import {
  useAgentChat,
  type ClientProposalRuntimeState,
} from "./use-agent-chat";

export interface AssistantDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onMobileCloseAutoFocus?: () => void;
  readonly userId: string;
  readonly timezone: string;
}

const MOBILE_ASSISTANT_QUERY = "(max-width: 767px)";
const subscribeMobile = (listener: () => void) => {
  const media = window.matchMedia(MOBILE_ASSISTANT_QUERY);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
};
const readMobile = () => window.matchMedia(MOBILE_ASSISTANT_QUERY).matches;
const readServerMobile = () => false;

const TOOL_LABELS: Record<string, string> = {
  ui_snapshot: "Reading visible page controls",
  ui_query: "Inspecting page options",
  ui_act: "Updating visible controls",
  getWorkspaceSnapshot: "Reading workspace overview",
  getTasks: "Checking tasks",
  findWritableProjects: "Finding the project",
  findWritableTasks: "Finding the task",
  findAssignableMembers: "Finding the assignee",
  resolveLocalTimes: "Resolving dates and times",
  getHabitsForDate: "Loading today's habits",
  getHabitMonthSummary: "Reading monthly habit history",
  semanticSearchWorkspace: "Searching notes & operations",
  getOperationDetails: "Inspecting operation blueprint",
  researchOperationTopic: "Researching web sources",
  proposeTaskActions: "Preparing task proposal",
  proposeNoteCreate: "Drafting note proposal",
  proposeNoteUpdate: "Preparing note update",
  proposeProjectChange: "Preparing project change",
  proposeOperationRevision: "Preparing private operation revision",
  findOwnedOperations: "Finding the operation",
  findWritableNotes: "Finding the note",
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
  onMobileCloseAutoFocus,
  userId,
  timezone,
}: AssistantDrawerProps) {
  const router = useRouter();
  const mobile = useSyncExternalStore(subscribeMobile, readMobile, readServerMobile);
  const [draft, setDraft] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>("review");
  const followTranscript = useRef(true);
  const wasOpen = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [input, setInput] = useState<HTMLTextAreaElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const attachComposer = useCallback((element: HTMLTextAreaElement | null) => {
    inputRef.current = element;
    setInput(element);
  }, []);

  const {
    messages,
    historyRevision,
    status,
    uiToolsPending,
    streamNotice,
    error,
    stop,
    sendPrompt,
    activeThreadId,
    threads,
    threadsLoading,
    threadLoading,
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

  const isStreaming = status === "submitted" || status === "streaming" || uiToolsPending;

  useEffect(() => {
    if (open) void refreshThreads();
  }, [open, refreshThreads]);

  useEffect(() => {
    if (!open || mobile || !input) return;
    const timer = setTimeout(() => input.focus({ preventScroll: true }), 60);
    return () => clearTimeout(timer);
  }, [open, mobile, input]);

  useEffect(() => {
    if (open && !wasOpen.current) followTranscript.current = true;
    wasOpen.current = open;
    const container = scrollContainerRef.current;
    if (open && container && followTranscript.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages, open, status, uiToolsPending, error, streamNotice]);

  useLayoutEffect(() => {
    const element = inputRef.current;
    if (!input || !element || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    const resize = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    resize();
    if (!element.parentElement || typeof ResizeObserver === "undefined") return;
    let width = element.parentElement.clientWidth;
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = entry?.target.clientWidth;
      if (nextWidth === undefined || nextWidth === width) return;
      width = nextWidth;
      resize();
    });
    observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [draft, input]);

  if (!open) {
    return null;
  }

  const suggestions = getPageAwareSuggestions(pageContext, metadata);
  const focusComposer = () => inputRef.current?.focus({ preventScroll: true });

  const submitPrompt = async (prompt: string, mode = approvalMode) => {
    if (isStreaming || threadLoading) return;
    focusComposer();
    followTranscript.current = true;
    await sendPrompt(prompt, mode);
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming || threadLoading) return;
    setDraft("");
    await submitPrompt(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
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

    const { proposalId, summary, payload, execution, reviewReason, status: initialStatus } =
      parsedOutput.data;
    const runtimeState: ClientProposalRuntimeState = proposalStates[
      proposalId
    ] ?? {
      status: initialStatus,
      actionLogId: execution?.actionLogId ?? null,
      summary: execution?.summary ?? null,
      createdEntityUrl: execution?.createdEntityUrl ?? null,
      error: null,
      automatic: Boolean(execution),
    };
    const displayState = {
      ...runtimeState,
      automatic: runtimeState.automatic ?? Boolean(execution),
      reviewReason,
    };

    const handleApprove = async (editedPayload: AgentProposalPayload) => {
      const checked = AgentProposalPayloadSchema.safeParse(editedPayload);
      if (!checked.success) {
        toast.error(checked.error.issues[0]?.message ?? "Review the selected changes.");
        return;
      }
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
      void undoAction(actionLogId, proposalId, displayState);
    };

    if (payload.proposalType === "habit.check_in") {
      return (
        <HabitCheckInCard
          key={key}
          proposalId={proposalId}
          summary={summary}
          initialPayload={payload}
          state={displayState}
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
          state={displayState}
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
          state={displayState}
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
          state={displayState}
          onApprove={(edited) => void handleApprove(edited)}
          onReject={handleReject}
          onUndo={handleUndo}
        />
      );
    }

    if (payload.proposalType === "operation.revise_draft" || payload.proposalType === "note.update" ||
      payload.proposalType === "project.create" || payload.proposalType === "project.update") {
      return <WorkspaceChangeCard key={key} proposalId={proposalId} payload={payload}
        state={displayState} onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject} onUndo={handleUndo} />;
    }

    return (
      <div key={key} className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
        <p>{summary}</p>
        <ProposalCardFooter state={displayState} approveLabel="Apply change" confirmPrompt="Apply this workspace change?"
          onApprove={() => void handleApprove(payload)} onReject={handleReject} onUndo={handleUndo} />
      </div>
    );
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
          const key = `${historyRevision}-${message.id}-${partIndex}`;

          if (partType === "text" && typeof part.text === "string") {
            const text = part.text.trim();
            if (!text) return null;
            return (
              <div
                key={key}
                className={cn(
                  "rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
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
            const activeMessage = isStreaming && messages.at(-1)?.id === message.id;
            const stopped = state === "output-error" || (!isDone && !activeMessage);
            return (
              <div
                key={key}
                className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground"
              >
                {isDone ? (
                  <Wrench className="size-3 text-done" aria-hidden="true" />
                ) : stopped ? null : (
                  <Loader2
                    className="size-3 animate-spin text-reminder"
                    aria-hidden="true"
                  />
                )}
                <span>{formatToolLabel(partType)}{stopped ? state === "output-error" ? " · Failed" : " · Cancelled" : ""}</span>
              </div>
            );
          }

          return null;
        })}
      </div>
    );
  };

  const content = (
    <aside
      aria-label="Folio Assistant"
      data-agent-hidden=""
      data-testid="assistant-drawer"
      className={cn("flex min-h-0 w-full flex-col overflow-hidden border-border bg-background text-foreground",
        mobile ? "h-full" : "fixed inset-y-0 right-0 z-40 border-l shadow-lg md:w-[420px] lg:static lg:z-auto lg:h-full lg:shrink-0 lg:shadow-none")}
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
            {approvalMode === "auto" ? <span className="text-[10px] text-muted-foreground">Auto</span> : null}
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
              followTranscript.current = true;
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
        <div className="max-h-[min(14rem,35dvh)] shrink-0 overflow-y-auto overscroll-contain border-b border-border bg-card/70 p-2.5">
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
                      focusComposer();
                      setHistoryOpen(false);
                      followTranscript.current = true;
                      void selectThread(thread.id);
                    }}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {thread.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      focusComposer();
                      void deleteThread(thread.id);
                    }}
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
        onScroll={(event) => {
          const region = event.currentTarget;
          followTranscript.current = region.scrollHeight - region.scrollTop - region.clientHeight < 48;
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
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
                      void submitPrompt(suggestions.featuredCard!.customizePrompt, "review")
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
                    onClick={() => void submitPrompt(chip.prompt)}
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
      {isStreaming && streamNotice ? <p role="status" className="px-3 py-1 text-[11px] text-muted-foreground">{streamNotice}</p> : null}
      <footer className="shrink-0 border-t border-border bg-card p-2.5">
        <div className="flex items-end gap-1.5 rounded-md border border-input bg-background p-1.5 focus-within:ring-1 focus-within:ring-ring">
          <textarea
            ref={attachComposer}
            rows={1}
            maxLength={8000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="Message Folio Assistant"
            placeholder="Ask Folio…"
            className="max-h-[min(9rem,28dvh)] min-h-9 min-w-0 flex-1 field-sizing-content resize-none overflow-y-auto overscroll-contain bg-transparent px-1.5 py-1 text-base md:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Button
            type="button"
            size={isStreaming ? "sm" : "icon"}
            variant={isStreaming ? "outline" : "default"}
            aria-label={isStreaming ? "Stop generating" : "Send message"}
            aria-disabled={!isStreaming && (!draft.trim() || threadLoading)}
            onClick={() => {
              if (isStreaming) {
                focusComposer();
                void stop();
              } else {
                void handleSubmit();
              }
            }}
            className={isStreaming
              ? "h-9 shrink-0 gap-1 border-overdue/40 bg-overdue/10 px-2.5 text-xs text-overdue hover:bg-overdue/15 md:h-8"
              : "size-9 shrink-0 aria-disabled:opacity-50 md:size-8"}
          >
            {isStreaming ? <>
              <Square className="size-3 fill-current" aria-hidden="true" />
              Stop
            </> : <ArrowUp className="size-3.5" aria-hidden="true" />}
          </Button>
        </div>
        <AgentSwitch
          label="Auto apply clear requests"
          description={approvalMode === "auto"
            ? "Ambiguous changes still need review. Applied changes have 24h Undo."
            : "Review changes before applying them."}
          checked={approvalMode === "auto"}
          onCheckedChange={(checked) => setApprovalMode(checked ? "auto" : "review")}
          disabled={isStreaming || threadLoading}
          className="mt-1.5 border-0 bg-transparent px-1 py-1"
        />
      </footer>
    </aside>
  );
  return mobile ? (
    <Sheet open modal={false} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        data-agent-hidden
        showCloseButton={false}
        className="overscroll-none p-0"
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onMobileCloseAutoFocus ? (event) => {
          event.preventDefault();
          onMobileCloseAutoFocus();
        } : undefined}
      >
        <SheetTitle className="sr-only">Folio Assistant</SheetTitle>
        <SheetDescription className="sr-only">Conversation and workspace change review</SheetDescription>
        {content}
      </SheetContent>
    </Sheet>
  ) : content;
}
