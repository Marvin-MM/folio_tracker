"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithToolCalls,
  type PrepareSendMessagesRequest,
  type UIMessage,
} from "ai";
import { toast } from "sonner";
import { isLoopbackHost, parseHttpOrigin } from "@/lib/loopback-url";
import { AgentPreferencesSchema, ProposalToolOutputSchema, uiActInputSchema, uiQueryInputSchema } from "@repo/contracts";
import type {
  AgentApprovalMode,
  AgentProposalPayload,
  AgentProposalStatus,
  AgentThreadDetail,
  AgentThreadSummary,
  ExecuteProposalResponse,
  UndoActionResponse,
} from "@repo/contracts";
import {
  invalidateWorkspaceDomains,
  type WorkspaceInvalidationDomain,
} from "@/lib/query/query-keys";
import { getUiAgentBridge } from "@/lib/ui-agent/bridge";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";
import { usePageContext } from "./page-context-provider";

export interface ClientProposalRuntimeState {
  readonly status: AgentProposalStatus | "executing" | "undoing";
  readonly actionLogId: string | null;
  readonly summary: string | null;
  readonly createdEntityUrl: string | null;
  readonly error: string | null;
  readonly automatic?: boolean;
  readonly reviewReason?: string;
  /** Server-enforced risk tier: "B" always waits for review, even in Auto Mode. */
  readonly riskTier?: "A" | "B";
}

interface CachedAgentJwt {
  readonly token: string;
  readonly expiresAtMs: number;
}

interface LiveTransportContext {
  threadId: string | null;
  pageContext: ReturnType<typeof usePageContext>["pageContext"];
  approvalMode: AgentApprovalMode;
}

async function fetchFreshAgentJwt(): Promise<CachedAgentJwt> {
  const res = await fetch("/api/agent/token", {
    method: "POST",
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error("Could not mint agent authentication token.");
  }
  const json = (await res.json()) as {
    ok?: boolean;
    token?: string;
    expiresAtMs?: number;
    data?: { token?: string; expiresAtMs?: number };
    error?: { message?: string };
  };
  const token = json.token ?? json.data?.token;
  const expiresAtMs = json.expiresAtMs ?? json.data?.expiresAtMs;
  if (!token || typeof expiresAtMs !== "number") {
    throw new Error(
      json.error?.message ?? "Agent token response was invalid."
    );
  }

  return { token, expiresAtMs };
}

function getAgentApiBaseUrl(): string {
  if (typeof window === "undefined" || isLoopbackHost(window.location.hostname)) return "/api/agent/runtime";
  return parseHttpOrigin(process.env.NEXT_PUBLIC_AGENT_API_URL)?.origin ?? "/api/agent/runtime";
}

export function useAgentChat(params: {
  readonly userId: string;
  readonly timezone: string;
}) {
  const { userId } = params;
  const router = useRouter();
  const queryClient = useQueryClient();
  const { pageContext, metadata } = usePageContext();

  const activeThreadId = useWorkspaceUIStore((s) => s.activeAgentThreadId);
  const setActiveThreadId = useWorkspaceUIStore(
    (s) => s.setActiveAgentThreadId
  );

  const liveContext = useRef<LiveTransportContext>({ threadId: activeThreadId, pageContext, approvalMode: "review" });
  const threadSelection = useRef(0);
  const threadLoad = useRef<AbortController | null>(null);
  const threadListLoad = useRef<AbortController | null>(null);
  const uiToolController = useRef<AbortController | null>(null);
  const uiToolCalls = useRef(new Set<string>());
  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [streamNotice, setStreamNotice] = useState<string | null>(null);
  /** Verified reads that finished before the first word of the reply, shown until the reply itself takes over. */
  const [livePreview, setLivePreview] = useState<UIMessage | null>(null);
  const [pendingUiTools, setPendingUiTools] = useState(0);
  const [proposalStates, setProposalStates] = useState<
    Record<string, ClientProposalRuntimeState>
  >({});
  const tokenCache = useRef<CachedAgentJwt | null>(null);
  const tokenRequest = useRef<Promise<CachedAgentJwt> | null>(null);
  const tokenGeneration = useRef(0);

  useEffect(() => {
    if (liveContext.current.pageContext.route !== pageContext.route) {
      uiToolController.current?.abort();
      getUiAgentBridge().clearStageHistory();
    }
    liveContext.current.pageContext = pageContext;
  }, [pageContext]);

  useEffect(() => () => {
    threadSelection.current++;
    threadLoad.current?.abort();
    threadListLoad.current?.abort();
    threadListLoad.current = null;
    uiToolController.current?.abort();
    tokenGeneration.current++;
    tokenCache.current = null;
    tokenRequest.current = null;
  }, [userId]);

  const getBearerToken = useCallback(async () => {
    const cached = tokenCache.current;
    if (cached && cached.expiresAtMs - Date.now() > 15_000) return cached.token;
    if (!tokenRequest.current) {
      const generation = tokenGeneration.current;
      tokenRequest.current = fetchFreshAgentJwt().then((minted) => {
        if (generation !== tokenGeneration.current) throw new Error("Assistant session changed.");
        tokenCache.current = minted;
        return minted;
      }).finally(() => {
        if (generation === tokenGeneration.current) tokenRequest.current = null;
      });
    }
    return (await tokenRequest.current).token;
  }, []);

  const fetchAgent = useCallback<typeof fetch>(async (input, init) => {
    const usedToken = new Headers(init?.headers).get("Authorization");
    const response = await fetch(input, init);
    if (response.status === 401 && usedToken === `Bearer ${tokenCache.current?.token}`) tokenCache.current = null;
    return response;
  }, []);

  const apiBase = useMemo(() => getAgentApiBaseUrl(), []);

  const assistantPreference = useCallback(async (checked?: boolean, signal?: AbortSignal) => {
    const token = await getBearerToken();
    const res = await fetchAgent(`${apiBase}/v1/preferences`, {
      method: checked === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(checked !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: checked === undefined ? undefined : JSON.stringify({ assistantAutoApply: checked }),
      signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Panda's Auto apply preference is unavailable.");
    const { data } = await res.json() as { data?: unknown };
    return AgentPreferencesSchema.parse(data).assistantAutoApply;
  }, [apiBase, fetchAgent, getBearerToken]);

  const refreshThreads = useCallback(async () => {
    threadListLoad.current?.abort();
    const load = new AbortController();
    threadListLoad.current = load;
    setThreadsLoading(true);
    try {
      const token = await getBearerToken();
      if (load.signal.aborted) return;
      const res = await fetchAgent(`${apiBase}/v1/threads`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: load.signal,
      });
      if (!res.ok) return;
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { threads: AgentThreadSummary[] };
      };
      if (!load.signal.aborted && body.ok && body.data) {
        setThreads(body.data.threads);
      }
    } catch {
      // Fail soft when VPS runtime is offline
    } finally {
      if (threadListLoad.current === load) {
        threadListLoad.current = null;
        setThreadsLoading(false);
      }
    }
  }, [apiBase, fetchAgent, getBearerToken]);

  const fetchChat = useCallback<typeof fetch>(async (input, init) => {
    const selection = threadSelection.current;
    const token = await getBearerToken();
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("Content-Type", "application/json");
    const response = await fetchAgent(input, { ...init, headers });
    const headerThreadId = response.headers.get("x-agent-thread-id");
    const context = liveContext.current;
    if (headerThreadId && headerThreadId !== context.threadId &&
      !init?.signal?.aborted && selection === threadSelection.current) {
      context.threadId = headerThreadId;
      setActiveThreadId(headerThreadId);
      void refreshThreads();
    }
    return response;
  }, [fetchAgent, getBearerToken, refreshThreads, setActiveThreadId]);

  const prepareChat = useCallback<PrepareSendMessagesRequest<UIMessage>>(({ messages, body, trigger }) => {
    const { threadId, pageContext, approvalMode } = liveContext.current;
    const bodyObj = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    return {
      body: {
        ...bodyObj,
        approvalMode: (bodyObj.approvalMode as AgentApprovalMode | undefined) ?? approvalMode,
        ...(threadId ? { threadId } : {}),
        ...(trigger === "regenerate-message" && threadId ? { retryLastTurn: true } : {}),
        messages: messages.slice(-1),
        pageContext,
      },
    };
  }, []);

  // The transport stores these callbacks and calls them after a message is submitted.
  // eslint-disable-next-line react-hooks/refs
  const transport = useMemo(() => new DefaultChatTransport({
    api: `${apiBase}/v1/chat`,
    fetch: fetchChat,
    prepareSendMessagesRequest: prepareChat,
  }), [apiBase, fetchChat, prepareChat]);

  // Ref for addToolOutput so onToolCall can call it cleanly without hook cycle
  const addToolOutputRef = useRef<
    | ((opts: {
        tool: string;
        toolCallId: string;
        output: unknown;
      }) => Promise<void>)
    | null
  >(null);

  const chat = useChat({
    id: `folio-agent-${userId}`,
    transport,
    // Fast models send hundreds of small updates a second; 20 renders a second reads just as smoothly.
    throttle: 50,
    sendAutomaticallyWhen: ({ messages }) => {
      const last = messages.at(-1);
      return lastAssistantMessageIsCompleteWithToolCalls({ messages }) &&
        (last?.parts.some((part) => "toolCallId" in part && uiToolCalls.current.has(part.toolCallId)) ?? false);
    },
    onData: (part) => {
      if (part.type === "data-status" && part.data && typeof part.data === "object" &&
        "message" in part.data && typeof part.data.message === "string") setStreamNotice(part.data.message);
      if (part.type === "data-live-read" && part.data && typeof part.data === "object" && "toolName" in part.data && "output" in part.data) {
        const { toolName, output } = part.data;
        // Same shape as the stored read, so it renders identically when the reply takes over.
        setLivePreview({
          id: "live-preview",
          role: "assistant",
          parts: [{ type: `tool-${String(toolName)}`, toolCallId: "live-preview", state: "output-available", input: {}, output } as unknown as UIMessage["parts"][number]],
        });
      }
    },
    onFinish: ({ message }) => {
      setStreamNotice(null);
      setLivePreview(null);
      const executions = message.parts.flatMap((part) => {
        if (!("state" in part) || part.state !== "output-available" || !("output" in part)) return [];
        const result = ProposalToolOutputSchema.safeParse(part.output);
        return result.success && result.data.execution ? [result.data.execution] : [];
      });
      if (executions.length === 0) return;
      const domains = [...new Set(executions.flatMap(({ affectedDomains }) => affectedDomains))];
      void invalidateWorkspaceDomains(
        queryClient, userId, domains,
      ).finally(() => router.refresh());
    },
    onToolCall: ({ toolCall }) => {
      const name = toolCall.toolName;
      if (name !== "ui_snapshot" && name !== "ui_query" && name !== "ui_act") return;

      const controller = uiToolController.current;
      const generation = threadSelection.current;
      if (!controller || controller.signal.aborted || uiToolCalls.current.has(toolCall.toolCallId)) return;
      uiToolCalls.current.add(toolCall.toolCallId);
      setPendingUiTools((count) => count + 1);
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        controller.signal.removeEventListener("abort", finish);
        if (generation === threadSelection.current) setPendingUiTools((count) => count - 1);
      };
      controller.signal.addEventListener("abort", finish, { once: true });

      // AI SDK uses the same job queue to process chunks and add tool output.
      void (async () => {
        const bridge = getUiAgentBridge();
        let output: unknown;
        try {
          const view = liveContext.current.pageContext.viewKind;
          if (view === "admin" || view === "settings") {
            throw new Error("Workspace UI tools are unavailable on this page.");
          }
          if (name === "ui_snapshot") {
            const controls = bridge.agent.snapshot().filter((entry) => !entry.offPage);
            const priority = controls.filter(({ component }) => component === "closed" || component === "tabs").slice(0, 28);
            const remaining = controls.filter((entry) => !priority.includes(entry)).slice(0, 28 - priority.length);
            output = { total: controls.length, controls: [...priority, ...remaining].map(
              ({ ref, component, label, value, items, actions, disabled, confirm, closed }) => ({
                ref, component, label, value: typeof value === "string" ? value.slice(0, 240) :
                  typeof value === "number" || typeof value === "boolean" ? value : undefined,
                items: items?.slice(0, 12), actions, disabled, confirm, closed,
              })
            ) };
          } else if (name === "ui_query") {
            output = await bridge.agent.query(uiQueryInputSchema.parse(toolCall.input ?? {}));
          } else {
            bridge.getStageHistory();
            output = await bridge.agent.act(uiActInputSchema.parse(toolCall.input), {
              signal: controller.signal,
            });
          }
        } catch {
          output = { ok: false, error: "The requested UI tool could not run." };
        }

        if (generation === threadSelection.current && !controller.signal.aborted) {
          await addToolOutputRef.current?.({ tool: name, toolCallId: toolCall.toolCallId, output });
        }
      })().catch(() => {
        if (generation === threadSelection.current && !controller.signal.aborted) {
          toast.error("Could not return the UI tool result.");
        }
      }).finally(finish);
    },
    onError: (err) => {
      setLivePreview(null);
      toast.error(err.message || "Assistant stream interrupted.");
    },
  });

  useEffect(() => {
    addToolOutputRef.current = chat.addToolOutput as unknown as (opts: {
      tool: string;
      toolCallId: string;
      output: unknown;
    }) => Promise<void>;
  }, [chat.addToolOutput]);

  const { stop } = chat;
  const cancelTurn = useCallback(() => {
    uiToolController.current?.abort();
    uiToolCalls.current.clear();
    setPendingUiTools(0);
    return stop();
  }, [stop]);

  const startNewThread = useCallback(() => {
    threadSelection.current++;
    threadLoad.current?.abort();
    threadLoad.current = null;
    setThreadLoading(false);
    void cancelTurn();
    const currentCtx = liveContext.current;
    if (currentCtx) currentCtx.threadId = null;
    setActiveThreadId(null);
    chat.setMessages([]);
    setProposalStates({});
    chat.clearError();
  }, [cancelTurn, chat, setActiveThreadId]);

  const selectThread = useCallback(
    async (threadId: string) => {
      threadLoad.current?.abort();
      const load = new AbortController();
      threadLoad.current = load;
      setThreadLoading(true);
      const selection = ++threadSelection.current;
      void cancelTurn();
      try {
        const token = await getBearerToken();
        const res = await fetchAgent(`${apiBase}/v1/threads/${threadId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: load.signal,
        });
        if (selection !== threadSelection.current || load.signal.aborted) return;
        if (!res.ok) {
          toast.error("Could not load conversation thread.");
          return;
        }
        const body = (await res.json()) as {
          ok?: boolean;
          data?: AgentThreadDetail;
        };
        if (selection !== threadSelection.current || load.signal.aborted || !body.ok || !body.data) return;

        const currentCtx = liveContext.current;
        if (currentCtx) currentCtx.threadId = threadId;
        setActiveThreadId(threadId);

        const loadedMessages: UIMessage[] = body.data.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({
            id: m.id,
            role: m.role as "user" | "assistant",
            parts: m.parts as unknown as UIMessage["parts"],
          }));

        chat.setMessages(loadedMessages);
        setHistoryRevision((revision) => revision + 1);

        const stateMap: Record<string, ClientProposalRuntimeState> = {};
        for (const p of body.data.proposals) {
          stateMap[p.id] = {
            status: p.status,
            actionLogId: p.actionLogId,
            summary: p.summary,
            createdEntityUrl: p.createdEntityUrl ?? null,
            error: null,
            automatic: p.automatic,
          };
        }
        setProposalStates(stateMap);
      } catch {
        if (selection === threadSelection.current && !load.signal.aborted) toast.error("Unable to reach agent runtime.");
      } finally {
        if (threadLoad.current === load && !load.signal.aborted) {
          threadLoad.current = null;
          setThreadLoading(false);
        }
      }
    },
    [apiBase, cancelTurn, chat, fetchAgent, getBearerToken, setActiveThreadId]
  );

  const deleteThread = useCallback(
    async (threadId: string) => {
      try {
        const token = await getBearerToken();
        const res = await fetchAgent(`${apiBase}/v1/threads/${threadId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          toast.error("Failed to delete thread.");
          return;
        }
        setThreads((prev) => prev.filter((t) => t.id !== threadId));
        if (liveContext.current.threadId === threadId) {
          startNewThread();
        }
        void refreshThreads();
      } catch {
        toast.error("Unable to delete thread.");
      }
    },
    [apiBase, fetchAgent, getBearerToken, refreshThreads, startNewThread]
  );

  const executeProposal = useCallback(
    async (
      proposalId: string,
      editedPayload?: AgentProposalPayload
    ): Promise<ExecuteProposalResponse | null> => {
      const selection = threadSelection.current;
      setProposalStates((prev) => ({
        ...prev,
        [proposalId]: {
          status: "executing",
          actionLogId: null,
          summary: null,
          createdEntityUrl: null,
          error: null,
        },
      }));

      try {
        const token = await getBearerToken();
        const res = await fetchAgent(
          `${apiBase}/v1/proposals/${proposalId}/execute`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(
              editedPayload ? { editedPayload } : {}
            ),
          }
        );

        const body = (await res.json()) as {
          ok?: boolean;
          data?: ExecuteProposalResponse;
          error?: { message?: string };
        };

        if (!res.ok || !body.ok || !body.data) {
          if (selection !== threadSelection.current) return null;
          const msg = body.error?.message ?? "Failed to apply proposal.";
          setProposalStates((prev) => ({
            ...prev,
            [proposalId]: {
              status: "pending",
              actionLogId: null,
              summary: null,
              createdEntityUrl: null,
              error: msg,
            },
          }));
          toast.error(msg);
          return null;
        }

        const data = body.data;
        if (selection === threadSelection.current) setProposalStates((prev) => ({
          ...prev,
          [proposalId]: {
            status: "executed",
            actionLogId: data.actionLogId,
            summary: data.summary,
            createdEntityUrl: data.createdEntityUrl ?? null,
            error: null,
          },
        }));

        await invalidateWorkspaceDomains(
          queryClient,
          userId,
          data.affectedDomains as WorkspaceInvalidationDomain[]
        );
        router.refresh();
        if (selection !== threadSelection.current) return null;
        toast.success(data.summary);
        return data;
      } catch (err) {
        if (selection !== threadSelection.current) return null;
        const msg =
          err instanceof Error ? err.message : "Failed to apply proposal.";
        setProposalStates((prev) => ({
          ...prev,
          [proposalId]: {
            status: "pending",
            actionLogId: null,
            summary: null,
            createdEntityUrl: null,
            error: msg,
          },
        }));
        toast.error(msg);
        return null;
      }
    },
    [apiBase, fetchAgent, getBearerToken, queryClient, router, userId]
  );

  const rejectProposal = useCallback(
    async (proposalId: string): Promise<boolean> => {
      const selection = threadSelection.current;
      try {
        const token = await getBearerToken();
        const res = await fetchAgent(
          `${apiBase}/v1/proposals/${proposalId}/reject`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (selection !== threadSelection.current) return res.ok;
        if (!res.ok) {
          toast.error("Could not reject proposal.");
          return false;
        }
        setProposalStates((prev) => ({
          ...prev,
          [proposalId]: {
            status: "rejected",
            actionLogId: null,
            summary: "Rejected",
            createdEntityUrl: null,
            error: null,
          },
        }));
        return true;
      } catch {
        if (selection === threadSelection.current) toast.error("Unable to reach agent runtime.");
        return false;
      }
    },
    [apiBase, fetchAgent, getBearerToken]
  );

  const undoAction = useCallback(
    async (actionLogId: string, proposalId: string, initialState?: ClientProposalRuntimeState): Promise<boolean> => {
      const selection = threadSelection.current;
      setProposalStates((prev) => ({
        ...prev,
        [proposalId]: {
          ...(prev[proposalId] ?? initialState ?? {
            actionLogId,
            summary: null,
            createdEntityUrl: null,
            error: null,
          }),
          status: "undoing",
        },
      }));

      try {
        const token = await getBearerToken();
        const res = await fetchAgent(`${apiBase}/v1/actions/${actionLogId}/undo`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = (await res.json()) as {
          ok?: boolean;
          data?: UndoActionResponse;
          error?: { message?: string };
        };
        if (!res.ok || !body.ok || !body.data) {
          if (selection !== threadSelection.current) return false;
          const msg = body.error?.message ?? "Failed to undo action.";
          setProposalStates((prev) => ({
            ...prev,
            [proposalId]: {
              ...prev[proposalId],
              status: "executed",
              actionLogId,
              summary: prev[proposalId]?.summary ?? null,
              createdEntityUrl: prev[proposalId]?.createdEntityUrl ?? null,
              error: msg,
            },
          }));
          toast.error(msg);
          return false;
        }

        if (selection === threadSelection.current) setProposalStates((prev) => ({
          ...prev,
          [proposalId]: {
            status: "undone",
            actionLogId,
            summary: body.data?.summary ?? "Undone",
            createdEntityUrl: null,
            error: null,
          },
        }));

        await invalidateWorkspaceDomains(
          queryClient,
          userId,
          body.data.affectedDomains as WorkspaceInvalidationDomain[]
        );
        router.refresh();
        toast.success(body.data.summary);
        return true;
      } catch {
        if (selection !== threadSelection.current) return false;
        setProposalStates((prev) => ({
          ...prev,
          [proposalId]: { ...prev[proposalId]!, status: "executed" },
        }));
        toast.error("Unable to undo action.");
        return false;
      }
    },
    [apiBase, fetchAgent, getBearerToken, queryClient, router, userId]
  );

  const setLiveApprovalMode = useCallback((mode: AgentApprovalMode) => {
    liveContext.current.approvalMode = mode;
  }, []);

  const sendPrompt = useCallback(
    async (text: string, approvalMode?: AgentApprovalMode) => {
      const trimmed = text.trim();
      if (!trimmed || pendingUiTools > 0 || chat.status === "submitted" || chat.status === "streaming") return;
      if (approvalMode) liveContext.current.approvalMode = approvalMode;
      threadLoad.current?.abort();
      threadLoad.current = null;
      setThreadLoading(false);
      setStreamNotice(null);
      setLivePreview(null);
      uiToolController.current?.abort();
      uiToolController.current = new AbortController();
      uiToolCalls.current.clear();
      const effectiveMode = approvalMode ?? liveContext.current.approvalMode;
      await chat.sendMessage({ text: trimmed }, { body: { approvalMode: effectiveMode } });
    },
    [chat, pendingUiTools]
  );

  const retryLastTurn = useCallback(async (approvalMode?: AgentApprovalMode) => {
    if (pendingUiTools > 0 || chat.status === "submitted" || chat.status === "streaming") return;
    const hasUser = chat.messages.some((m) => m.role === "user");
    if (!hasUser) return;
    if (approvalMode) liveContext.current.approvalMode = approvalMode;
    threadLoad.current?.abort();
    threadLoad.current = null;
    setThreadLoading(false);
    setStreamNotice(null);
    setLivePreview(null);
    uiToolController.current?.abort();
    uiToolController.current = new AbortController();
    uiToolCalls.current.clear();
    chat.clearError();
    await chat.regenerate({ body: { approvalMode: approvalMode ?? liveContext.current.approvalMode } });
  }, [chat, pendingUiTools]);

  return {
    assistantPreference,
    setLiveApprovalMode,
    messages: chat.messages,
    status: chat.status,
    uiToolsPending: pendingUiTools > 0,
    streamNotice,
    livePreview,
    error: chat.error,
    stop: cancelTurn,
    clearError: chat.clearError,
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
    historyRevision,
    executeProposal,
    rejectProposal,
    undoAction,
    pageContext,
    metadata,
  };
}
