"use client";

import {
  createAgent,
  registerTools,
  type AgentAction,
  type ObservedChange,
} from "@ui-sdk/react/agent";
import {
  createHistory,
  stageChanges,
  type StagedChange,
} from "@ui-sdk/react/history";
import type {
  ObservedUiChange,
  ObservedUiChangeSource,
} from "@repo/contracts";

export type UiAgentInstance = ReturnType<typeof createAgent>;
export type UiStageHistory = ReturnType<typeof createHistory>;

export interface AgentConfirmRequest {
  readonly title: string;
  readonly description: string;
  readonly step: AgentAction;
  readonly signal: AbortSignal;
}

export type AgentConfirmHandler = (
  request: AgentConfirmRequest
) => Promise<boolean>;

const MAX_RECENT_UI_CHANGES = 10;

const DESTRUCTIVE_OR_SUBMIT_PATTERN =
  /\b(delete|remove|destroy|erase|purge|publish|approve|confirm|save|submit|revoke|suspend|send|transfer|archive)\b/i;

function normalizeChangeSource(raw: unknown): ObservedUiChangeSource {
  switch (raw) {
    case "keyboard":
    case "pointer":
    case "mouse":
    case "touch":
    case "programmatic":
      return raw;
    default:
      return "unknown";
  }
}

function sanitizeValuePreview(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value === "[redacted]") return "[redacted]";
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.replace(/\s+/g, " ").trim();
    return trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
  }
  if (Array.isArray(value)) {
    const joined = value.map((item) => String(item)).join(", ");
    return joined.length > 160 ? `${joined.slice(0, 159)}…` : joined;
  }
  return "[object]";
}

function requiresConfirmation(step: AgentAction): string | null {
  if (step.confirm && step.confirm.trim().length > 0) {
    return step.confirm.trim();
  }

  if (step.action === "press") {
    const argLabel =
      typeof step.args?.[0] === "string" ? step.args[0] : "";
    const targetText = `${step.label ?? ""} ${argLabel}`.trim();
    if (DESTRUCTIVE_OR_SUBMIT_PATTERN.test(targetText)) {
      return `Allow the assistant to press "${argLabel || step.label || step.ref}"?`;
    }
  }

  return null;
}

export interface UiAgentBridgeController {
  readonly agent: UiAgentInstance;
  registerConfirmHandler(handler: AgentConfirmHandler): () => void;
  drainRecentUiChanges(): ObservedUiChange[];
  peekRecentUiChanges(): readonly ObservedUiChange[];
  getStageHistory(): UiStageHistory;
  stageChanges(changes: StagedChange[]): ReturnType<typeof stageChanges>;
  enableWebMcpTools(): () => void;
  stopObserving(): void;
}

export function createUiAgentBridge(options?: {
  timeoutMs?: number;
  stageRootSelector?: string;
}): UiAgentBridgeController {
  let confirmHandler: AgentConfirmHandler | null = null;
  const recentChanges: ObservedUiChange[] = [];
  const stageRootSelector =
    options?.stageRootSelector ?? "[data-agent-stage-root]";

  const agent = createAgent({
    timeout: options?.timeoutMs,
    allow: (step, { signal }) => {
      const prompt = requiresConfirmation(step);
      if (!prompt) {
        return true;
      }
      if (signal.aborted || !confirmHandler) {
        return false;
      }
      return confirmHandler({
        title: step.label ? `Confirm action on ${step.label}` : "Confirm action",
        description: prompt,
        step,
        signal,
      });
    },
  });

  const stopObserving = agent.subscribe((change: ObservedChange) => {
    if (change.source === "agent") {
      return;
    }

    const entry: ObservedUiChange = {
      ref: change.ref,
      component: change.component,
      label: change.label ?? change.ref,
      key: change.key,
      valuePreview: sanitizeValuePreview(change.value),
      reason: change.reason ?? null,
      source: normalizeChangeSource(change.source),
      timestampMs: Date.now(),
    };

    recentChanges.push(entry);
    if (recentChanges.length > MAX_RECENT_UI_CHANGES) {
      recentChanges.splice(0, recentChanges.length - MAX_RECENT_UI_CHANGES);
    }
  });

  let historyInstance: UiStageHistory | null = null;

  return {
    agent,
    registerConfirmHandler(handler: AgentConfirmHandler) {
      confirmHandler = handler;
      return () => {
        if (confirmHandler === handler) {
          confirmHandler = null;
        }
      };
    },
    drainRecentUiChanges() {
      return recentChanges.splice(0);
    },
    peekRecentUiChanges() {
      return [...recentChanges];
    },
    getStageHistory() {
      if (!historyInstance) {
        historyInstance = createHistory(agent, {
          within: () =>
            typeof document !== "undefined"
              ? document.querySelector<HTMLElement>(stageRootSelector)
              : null,
          keys: ["value", "checked", "pressed"],
        });
      }
      return historyInstance;
    },
    stageChanges(changes: StagedChange[]) {
      return stageChanges(agent, changes);
    },
    enableWebMcpTools() {
      // External browser agents via WebMCP require mandatory confirmation for ALL
      // button presses and ALL data-agent-confirm controls.
      return registerTools(agent, {
        allow: (step, { signal }) => {
          const needsConfirm =
            step.action === "press" ||
            Boolean(step.confirm && step.confirm.trim().length > 0);
          if (!needsConfirm) {
            return true;
          }
          if (signal.aborted || !confirmHandler) {
            return false;
          }
          const prompt =
            step.confirm?.trim() ||
            `Allow external browser agent to press "${String(step.args?.[0] ?? step.label ?? step.ref)}"?`;
          return confirmHandler({
            title: "Confirm WebMCP browser agent action",
            description: prompt,
            step,
            signal,
          });
        },
      });
    },
    stopObserving,
  };
}

let singletonBridge: UiAgentBridgeController | null = null;

export function getUiAgentBridge(): UiAgentBridgeController {
  if (!singletonBridge) {
    singletonBridge = createUiAgentBridge();
  }
  return singletonBridge;
}

export function drainRecentUiChanges(): ObservedUiChange[] {
  return singletonBridge ? singletonBridge.drainRecentUiChanges() : [];
}
