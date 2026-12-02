"use client";

import { useEffect } from "react";
import { getUiAgentBridge } from "@/lib/ui-agent/bridge";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";

/**
 * Opt-in WebMCP browser tool registration.
 * Strictly OFF by default (`webMcpEnabled === false`).
 * When explicitly enabled in `/app/settings`, registers Folio's sanitized UI
 * SDK controls via `registerTools(agent, { allow })` with mandatory user
 * confirmation for all `press` and `data-agent-confirm` steps, and unregisters
 * cleanly on disable or unmount.
 */
export function WebMcpBridgeEffect() {
  const webMcpEnabled = useWorkspaceUIStore((s) => s.webMcpEnabled);

  useEffect(() => {
    if (!webMcpEnabled) {
      return;
    }
    const bridge = getUiAgentBridge();
    const unregister = bridge.enableWebMcpTools();
    return () => {
      unregister();
    };
  }, [webMcpEnabled]);

  return null;
}
