"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import { toast } from "sonner";
import type {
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
}

interface CachedAgentJwt {
  readonly token: string;
  readonly expiresAtMs: number;
}

interface LiveTransportContext {
  threadId: string | null;
  pageContext: ReturnType<typeof usePageContext>["pageContext"];
  timezone: string;
}

// Strictly in-memory (never persisted to localStorage), partitioned by userId.
const jwtCacheByUser = new Map<string, CachedAgentJwt>();
const liveContextByUser = new Map<string, LiveTransportContext>();

async function fetchFreshAgentJwt(userId: string): Promise<string> {
  const cached = jwtCacheByUser.get(userId);
  if (cached && cached.expiresAtMs - Date.now() > 15_000) {
    return cached.token;
  }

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

  jwtCacheByUser.set(userId, {
    token,
    expiresAtMs,
  });
  return token;
}

function getAgentApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_AGENT_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  if (typeof window !== "undefined") {
    return `${window.location.protocol}//${window.location.hostname}:4000`;
  }
  return "http://localhost:4000";
}

export function useAgentChat(params: {
  readonly userId: string;
  readonly timezone: string;
}) {
  const { userId, timezone } = params;
  const router = useRouter();
  const queryClient = useQueryClient();
  const { pageContext, metadata } = usePageContext();

  const activeThreadId = useWorkspaceUIStore((s) => s.activeAgentThreadId);
  const setActiveThreadId = useWorkspaceUIStore(
    (s) => s.setActiveAgentThreadId
  );

  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [proposalStates, setProposalStates] = useState<
    Record<string, ClientProposalRuntimeState>
  >({});

  // Synchronize live transport context cleanly outside render
  useEffect(() => {
    liveContextByUser.set(userId, {
      threadId: activeThreadId,
      pageContext,
      timezone,
    });
  }, [activeThreadId, pageContext, timezone, userId]);

  const getBearerToken = useCallback(
    () => fetchFreshAgentJwt(userId),
    [userId]
  );

  const apiBase = useMemo(() => getAgentApiBaseUrl(), []);

  const refreshThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const token = await getBearerToken();
      const res = await fetch(`${apiBase}/v1/threads`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { threads: AgentThreadSummary[] };
      };
      if (body.ok && body.data) {
        setThreads(body.data.threads);
      }
    } catch {
      // Fail soft when VPS runtime is offline
    } finally {
      setThreadsLoading(false);
    }
  }, [apiBase, getBearerToken]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: `${apiBase}/v1/chat`,
        fetch: async (input, init) => {
          const token = await fetchFreshAgentJwt(userId);
          const headers = new Headers(init?.headers);
          headers.set("Authorization", `Bearer ${token}`);
          headers.set("Content-Type", "application/json");
          const response = await fetch(input, {
            ...init,
            headers,
          });
          const headerThreadId = response.headers.get("x-agent-thread-id");
          const currentCtx = liveContextByUser.get(userId);
          if (headerThreadId && headerThreadId !== currentCtx?.threadId) {
            if (currentCtx) {
              currentCtx.threadId = headerThreadId;
            }
            setActiveThreadId(headerThreadId);
            void refreshThreads();
          }
          return response;
        },
        prepareSendMessagesRequest: ({ messages, body }) => {
          const bridge = getUiAgentBridge();
          const currentCtx = liveContextByUser.get(userId);
          return {
            body: {
              ...body,
              ...(currentCtx?.threadId
                ? { threadId: currentCtx.threadId }
                : {}),
              messages,
              ...(currentCtx?.pageContext
                ? { pageContext: currentCtx.pageContext }
                : {}),
              recentUiChanges: bridge.drainRecentUiChanges(),
              timezone: currentCtx?.timezone ?? "UTC",
              clientNowIso: new Date().toISOString(),
            },
          };
        },
      }),
    [apiBase, refreshThreads, setActiveThreadId, userId]
  );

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
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    onToolCall: ({ toolCall }) => {
      const name = toolCall.toolName;
      if (name !== "ui_snapshot" && name !== "ui_query" && name !== "ui_act") {
        return;
      }

      // Execute Plane 1 UI SDK tool in browser asynchronously without awaiting
      // addToolOutput inside onToolCall (AI SDK 7 deadlock-prevention pattern).
      void (async () => {
        const bridge = getUiAgentBridge();
        // Ensure stage history is attached before any ui_act runs
        bridge.getStageHistory();

        let output: unknown;
        try {
          if (name === "ui_snapshot") {
            const input = (toolCall.input ?? {}) as {
              includeOffPage?: boolean;
            };
            const snap = bridge.agent.snapshot();
            output = input.includeOffPage
              ? snap
              : snap.filter((component) => !component.offPage);
          } else if (name === "ui_query") {
            const input = (toolCall.input ?? {}) as {
              text?: string;
              within?: string;
              kind?: string;
              from?: number;
            };
            output = await bridge.agent.query(input);
          } else if (name === "ui_act") {
            const input = (toolCall.input ?? { steps: [] }) as {
              steps: Array<{
                ref: string;
                action: string;
                args?: unknown[];
              }>;
            };
            output = await bridge.agent.act({ steps: input.steps });
          }
        } catch (err) {
          output = {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Client UI tool execution failed.",
          };
        }

        const emit = addToolOutputRef.current;
        if (emit) {
          void emit({
            tool: name,
            toolCallId: toolCall.toolCallId,
            output,
          });
        }
      })();
    },
    onError: (err) => {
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

  const startNewThread = useCallback(() => {
    chat.stop();
    const currentCtx = liveContextByUser.get(userId);
    if (currentCtx) currentCtx.threadId = null;
    setActiveThreadId(null);
    chat.setMessages([]);
    setProposalStates({});
    chat.clearError();
  }, [chat, setActiveThreadId, userId]);

  const selectThread = useCallback(
    async (threadId: string) => {
      chat.stop();
      try {
        const token = await getBearerToken();
        const res = await fetch(`${apiBase}/v1/threads/${threadId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) {
          toast.error("Could not load conversation thread.");
          return;
        }
        const body = (await res.json()) as {
          ok?: boolean;
          data?: AgentThreadDetail;
        };
        if (!body.ok || !body.data) return;

        const currentCtx = liveContextByUser.get(userId);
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

        const stateMap: Record<string, ClientProposalRuntimeState> = {};
        for (const p of body.data.proposals) {
          stateMap[p.id] = {
            status: p.status,
            actionLogId: p.actionLogId,
            summary: p.summary,
            createdEntityUrl: p.createdEntityUrl ?? null,
            error: null,
          };
        }
        setProposalStates(stateMap);
      } catch {
        toast.error("Unable to reach agent runtime.");
      }
    },
    [apiBase, chat, getBearerToken, setActiveThreadId, userId]
  );

  const deleteThread = useCallback(
    async (threadId: string) => {
      try {
        const token = await getBearerToken();
        const res = await fetch(`${apiBase}/v1/threads/${threadId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          toast.error("Failed to delete thread.");
          return;
        }
        setThreads((prev) => prev.filter((t) => t.id !== threadId));
        if (liveContextByUser.get(userId)?.threadId === threadId) {
          startNewThread();
        }
      } catch {
        toast.error("Unable to delete thread.");
      }
    },
    [apiBase, getBearerToken, startNewThread, userId]
  );

  const executeProposal = useCallback(
    async (
      proposalId: string,
      editedPayload?: AgentProposalPayload
    ): Promise<ExecuteProposalResponse | null> => {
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
        const res = await fetch(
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
        setProposalStates((prev) => ({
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
        toast.success(data.summary);
        return data;
      } catch (err) {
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
    [apiBase, getBearerToken, queryClient, router, userId]
  );

  const rejectProposal = useCallback(
    async (proposalId: string): Promise<boolean> => {
      try {
        const token = await getBearerToken();
        const res = await fetch(
          `${apiBase}/v1/proposals/${proposalId}/reject`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          }
        );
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
        toast.error("Unable to reach agent runtime.");
        return false;
      }
    },
    [apiBase, getBearerToken]
  );

  const undoAction = useCallback(
    async (actionLogId: string, proposalId: string): Promise<boolean> => {
      setProposalStates((prev) => ({
        ...prev,
        [proposalId]: {
          ...(prev[proposalId] ?? {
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
        const res = await fetch(`${apiBase}/v1/actions/${actionLogId}/undo`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = (await res.json()) as {
          ok?: boolean;
          data?: UndoActionResponse;
          error?: { message?: string };
        };
        if (!res.ok || !body.ok || !body.data) {
          const msg = body.error?.message ?? "Failed to undo action.";
          setProposalStates((prev) => ({
            ...prev,
            [proposalId]: {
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

        setProposalStates((prev) => ({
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
        toast.error("Unable to undo action.");
        return false;
      }
    },
    [apiBase, getBearerToken, queryClient, router, userId]
  );

  const sendPrompt = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      await chat.sendMessage({ text: trimmed });
    },
    [chat]
  );

  return {
    messages: chat.messages,
    status: chat.status,
    error: chat.error,
    stop: chat.stop,
    clearError: chat.clearError,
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
  };
}
