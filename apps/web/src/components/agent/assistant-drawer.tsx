"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { toast } from "sonner";
import {
  ArrowUp,
  History,
  Loader2,
  MessageSquarePlus,
  RotateCw,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type { AgentApprovalMode } from "@repo/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { AgentSwitch } from "@/components/ui-agent";
import { cn } from "@/lib/utils";
import { AutoModeConfirmDialog } from "./auto-mode-confirm-dialog";
import { PandaIcon } from "./panda-icon";
import { ConversationTurns } from "./conversation-turns";
import { getPageAwareSuggestions } from "./page-suggestions";
import { StagedChangesBanner } from "./staged-changes-banner";
import { AssistantMessage, hasVisibleAssistantContent, isVisiblyWorking } from "./assistant-message";
import type { ProposalActions } from "./proposal-part";
import { useAgentChat } from "./use-agent-chat";

const Panda3DMascot = dynamic(
  () => import("./panda-3d-mascot").then((mod) => mod.Panda3DMascot),
  {
    ssr: false,
    loading: () => (
      <div className="inline-flex size-[104px] items-center justify-center">
        <PandaIcon size={76} />
      </div>
    ),
  }
);

export interface AssistantDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onMobileCloseAutoFocus?: () => void;
  readonly docked?: boolean;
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

export function AssistantDrawer({
  open,
  onClose,
  onMobileCloseAutoFocus,
  docked = false,
  userId,
  timezone,
}: AssistantDrawerProps) {
  const mobile = useSyncExternalStore(subscribeMobile, readMobile, readServerMobile);
  const [draft, setDraft] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [autoConfirmOpen, setAutoConfirmOpen] = useState(false);
  const followTranscript = useRef(true);
  const wasOpen = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [input, setInput] = useState<HTMLTextAreaElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const attachComposer = useCallback((element: HTMLTextAreaElement | null) => {
    inputRef.current = element;
    setInput(element);
  }, []);

  const {
    assistantPreference,
    setLiveApprovalMode,
    messages,
    historyRevision,
    status,
    uiToolsPending,
    streamNotice,
    livePreview,
    error,
    stop,
    sendPrompt,
    retryLastTurn,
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

  const queryClient = useQueryClient();
  const approvalKey = ["workspace", userId, "assistant-auto-apply"] as const;
  const approval = useQuery({
    queryKey: approvalKey,
    enabled: open,
    staleTime: 30_000,
    queryFn: ({ signal }) => assistantPreference(undefined, signal),
  });
  const saveApproval = useMutation({
    mutationFn: (checked: boolean) => assistantPreference(checked),
    onMutate: () => queryClient.cancelQueries({ queryKey: approvalKey }),
    onSuccess: async (checked) => {
      await queryClient.cancelQueries({ queryKey: approvalKey });
      queryClient.setQueryData(approvalKey, checked);
      toast.success(
        checked
          ? "Auto Mode (Full Access) enabled."
          : "Switched back to Review Mode."
      );
    },
    onError: () => {
      toast.error("Panda's Auto Mode preference could not be saved.");
      void queryClient.invalidateQueries({ queryKey: approvalKey });
    },
  });
  const autoApply = approval.data === true;

  useEffect(() => {
    setLiveApprovalMode(autoApply ? "auto" : "review");
  }, [autoApply, setLiveApprovalMode]);

  const isStreaming = status === "submitted" || status === "streaming" || uiToolsPending;

  const lastMessage = messages.at(-1);
  const hasUserPrompt = messages.some((m) => m.role === "user");
  const lastTurnBroken =
    !isStreaming &&
    !error &&
    hasUserPrompt &&
    ((lastMessage?.role === "assistant" && !hasVisibleAssistantContent(lastMessage)) ||
      lastMessage?.role === "user");

  useEffect(() => {
    if (open) void refreshThreads();
  }, [open, refreshThreads]);

  useEffect(() => {
    if (!open || mobile || !input) return;
    const timer = setTimeout(() => input.focus({ preventScroll: true }), 60);
    return () => clearTimeout(timer);
  }, [open, mobile, input]);

  useLayoutEffect(() => {
    if (open && mobile && document.activeElement === document.body) {
      closeButtonRef.current?.focus({ preventScroll: true });
    }
  }, [historyOpen, isStreaming, messages, mobile, open, threadLoading]);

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

  const focusComposer = () => inputRef.current?.focus({ preventScroll: true });

  const submitPrompt = async (prompt: string, mode?: AgentApprovalMode) => {
    if (isStreaming || threadLoading || saveApproval.isPending) return;
    focusComposer();
    followTranscript.current = true;
    await sendPrompt(prompt, mode ?? (autoApply ? "auto" : "review"));
  };

  // Finished messages are memoized, so what they receive must keep its identity between renders.
  const submitPromptRef = useRef(submitPrompt);
  useEffect(() => { submitPromptRef.current = submitPrompt; });
  const handlePrompt = useCallback((text: string) => void submitPromptRef.current(text), []);
  const proposalActions = useMemo<ProposalActions>(
    () => ({ execute: executeProposal, reject: rejectProposal, undo: undoAction }),
    [executeProposal, rejectProposal, undoAction],
  );

  if (!open) {
    return null;
  }

  const suggestions = getPageAwareSuggestions(pageContext, metadata);
  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming || threadLoading || saveApproval.isPending) return;
    setDraft("");
    await submitPrompt(trimmed, autoApply ? "auto" : "review");
  };

  const handleRetry = () => {
    if (isStreaming || threadLoading) return;
    followTranscript.current = true;
    void retryLastTurn(autoApply ? "auto" : "review");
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

  const renderMessage = (message: UIMessage) => {
    const key = `${historyRevision}-${message.id}`;
    if (message.role === "user") {
      const text = message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim();
      return text ? (
        <p key={key} className="rounded-2xl rounded-br-md bg-muted px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{text}</p>
      ) : null;
    }
    const latest = lastMessage?.id === message.id;
    return (
      <AssistantMessage
        key={key}
        message={message}
        live={isStreaming && latest}
        latest={latest}
        interactive={!isStreaming && !threadLoading}
        timezone={timezone}
        proposalStates={proposalStates}
        proposalActions={proposalActions}
        onPrompt={handlePrompt}
      />
    );
  };

  // A finished read is worth showing before the first word of the answer arrives.
  const awaitingFirstOutput = isStreaming && !(lastMessage?.role === "assistant" && hasVisibleAssistantContent(lastMessage));
  const resumable = threads[0];

  const content = (
    <aside
      aria-label="Panda"
      data-agent-hidden=""
      data-testid="assistant-drawer"
      className={cn(
        "flex min-h-0 w-full flex-col overflow-hidden border-border bg-background text-foreground",
        mobile || docked
          ? "h-full max-h-full"
          : "fixed inset-y-0 right-0 z-40 h-dvh max-h-dvh border-l shadow-lg md:w-[420px]"
      )}
    >
      {/* Header */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background">
            <PandaIcon size={23} />
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
              Panda
            </h2>
            {approval.data !== undefined ? (
              <span
                data-testid="panda-mode-badge"
                className={cn(
                  "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium",
                  autoApply
                    ? "border border-done/35 bg-done/12 text-done"
                    : "border border-border bg-background text-muted-foreground"
                )}
              >
                {autoApply ? <Zap className="size-2.5" aria-hidden="true" /> : null}
                {autoApply ? "Auto" : "Review"}
              </span>
            ) : null}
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
            ref={closeButtonRef}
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

      {/* Conversation Stream or 3D Panda New Chat Empty State */}
      <div
        ref={scrollContainerRef}
        onScroll={(event) => {
          const region = event.currentTarget;
          followTranscript.current = region.scrollHeight - region.scrollTop - region.clientHeight < 48;
        }}
        className="folio-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
      >
        {messages.length === 0 ? (
          <div className="flex flex-col space-y-4 py-2">
            {/* Centered 3D Panda Mascot + Welcoming Copy */}
            <div className="flex flex-col items-center pt-0.5 text-center">
              <Panda3DMascot size={104} />
              <div className="mt-0.5 space-y-1">
                <p className="text-sm font-semibold tracking-tight text-foreground">
                  Meet Panda
                </p>
                <p className="mx-auto max-w-[26ch] text-xs leading-relaxed text-muted-foreground">
                  Ask Panda to do anything in your workspace.
                </p>
                {suggestions.subtitle ? (
                  <p className="mx-auto max-w-[34ch] text-[11px] leading-relaxed text-muted-foreground/85">
                    {suggestions.subtitle}
                  </p>
                ) : null}
              </div>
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
                      onClick={() => {
                        closeButtonRef.current?.focus({ preventScroll: true });
                        metadata.onQuickImportPreviousMonth?.();
                      }}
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

            {resumable && !threadLoading ? (
              <button
                type="button"
                onClick={() => {
                  focusComposer();
                  followTranscript.current = true;
                  void selectThread(resumable.id);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <History className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">Continue: <span className="text-foreground">{resumable.title}</span></span>
              </button>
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
          <div className="space-y-4">
            <ConversationTurns key={historyRevision} messages={messages} renderMessage={renderMessage} />
            {awaitingFirstOutput && livePreview ? (
              <AssistantMessage
                message={livePreview}
                live
                latest
                interactive={false}
                timezone={timezone}
                proposalStates={proposalStates}
                proposalActions={proposalActions}
                onPrompt={handlePrompt}
              />
            ) : null}
            {isStreaming && !isVisiblyWorking(lastMessage) ? (
              <p role="status" className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                <span>{streamNotice || "Thinking…"}</span>
              </p>
            ) : null}
            {error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-overdue/40 bg-overdue/10 px-2.5 py-2 text-[11px] text-overdue"
              >
                <span className="min-w-0 flex-1">
                  {error.message || "Could not complete turn. Please retry."}
                </span>
                {hasUserPrompt ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleRetry}
                    disabled={isStreaming || threadLoading}
                    className="h-7 shrink-0 gap-1 border-overdue/40 bg-background px-2 text-[11px] text-foreground hover:bg-muted"
                  >
                    <RotateCw className="size-3" aria-hidden="true" />
                    Retry
                  </Button>
                ) : null}
              </div>
            ) : null}
            {lastTurnBroken ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-[11px] text-muted-foreground"
              >
                <span>Panda&rsquo;s response was interrupted or empty.</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleRetry}
                  disabled={isStreaming || threadLoading}
                  className="h-7 shrink-0 gap-1 px-2 text-[11px] text-foreground"
                >
                  <RotateCw className="size-3" aria-hidden="true" />
                  Retry
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Composer Footer */}
      <footer className="shrink-0 border-t border-border bg-card p-2.5">
        <div className="flex flex-col rounded-lg border border-input bg-background transition-shadow focus-within:ring-1 focus-within:ring-ring">
          <textarea
            ref={attachComposer}
            rows={2}
            maxLength={8000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="Message Panda"
            placeholder="Ask Panda to organize, edit, chart, or draft…"
            className="folio-scroll max-h-[min(10.5rem,30dvh)] min-h-[2.75rem] w-full field-sizing-content resize-none overflow-y-auto overscroll-contain bg-transparent px-2.5 pt-2 pb-1 text-base md:text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-0.5">
            <span className="truncate text-[10px] text-muted-foreground/80">
              {autoApply ? "Auto Mode · instant execution" : "Review Mode · asks first"}
            </span>
            <Button
              type="button"
              size={isStreaming ? "sm" : "icon"}
              variant={isStreaming ? "outline" : "default"}
              aria-label={isStreaming ? "Stop generating" : "Send message"}
              aria-disabled={!isStreaming && (!draft.trim() || threadLoading || saveApproval.isPending)}
              onClick={() => {
                if (isStreaming) {
                  focusComposer();
                  void stop();
                } else {
                  void handleSubmit();
                }
              }}
              className={isStreaming
                ? "h-8 shrink-0 gap-1 border-overdue/40 bg-overdue/10 px-2.5 text-xs text-overdue hover:bg-overdue/15 md:h-7"
                : "size-8 shrink-0 rounded-md aria-disabled:opacity-50 md:size-7"}
            >
              {isStreaming ? <>
                <Square className="size-3 fill-current" aria-hidden="true" />
                Stop
              </> : <ArrowUp className="size-3.5" aria-hidden="true" />}
            </Button>
          </div>
        </div>
        <AgentSwitch
          label="Auto Mode (Full Access)"
          description={approval.isError && approval.data === undefined
            ? "Auto Mode setting unavailable. Reopen Panda to retry."
            : approval.data === undefined ? "Loading your account preference…"
              : autoApply
              ? "Executes clear requests automatically · 24h Undo · Operations stay private drafts."
              : "Review and approve changes before Panda applies them."}
          checked={autoApply}
          onCheckedChange={(checked, details) => {
            if (details.source === "agent") {
              details.cancel();
              return;
            }
            if (checked) {
              details.cancel();
              setAutoConfirmOpen(true);
            } else {
              setLiveApprovalMode("review");
              saveApproval.mutate(false);
            }
          }}
          disabled={isStreaming || threadLoading || saveApproval.isPending || approval.data === undefined}
          className="mt-1.5 border-0 bg-transparent px-1 py-1"
        />
      </footer>

      <AutoModeConfirmDialog
        open={autoConfirmOpen}
        pending={saveApproval.isPending}
        onOpenChange={setAutoConfirmOpen}
        onConfirm={async () => {
          const enabled = await saveApproval.mutateAsync(true);
          setLiveApprovalMode(enabled ? "auto" : "review");
        }}
      />
    </aside>
  );

  return mobile ? (
    <Sheet open modal={false} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        aria-modal="true"
        data-agent-hidden
        showCloseButton={false}
        className="overscroll-none p-0"
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onMobileCloseAutoFocus ? (event) => {
          event.preventDefault();
          onMobileCloseAutoFocus();
        } : undefined}
      >
        <SheetTitle className="sr-only">Panda</SheetTitle>
        <SheetDescription className="sr-only">Conversation and workspace change review</SheetDescription>
        {content}
      </SheetContent>
    </Sheet>
  ) : docked || typeof document === "undefined" ? content : createPortal(content, document.body);
}
