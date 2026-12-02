"use client";

import { useEffect, useState } from "react";
import { describeEntry, type HistoryEntry } from "@ui-sdk/react/history";
import { History, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getUiAgentBridge } from "@/lib/ui-agent/bridge";

/**
 * Live UI History & Revert Staged Changes banner powered by UI SDK's
 * `createHistory` + `describeEntry`. Appears automatically whenever the
 * assistant stages live form edits inside `[data-agent-stage-root]` (e.g.
 * Operation Builder) so the user can inspect or revert every staged change
 * with zero database mutations.
 */
export function StagedChangesBanner() {
  const [agentEntries, setAgentEntries] = useState<readonly HistoryEntry[]>([]);
  const [reverting, setReverting] = useState(false);

  useEffect(() => {
    const bridge = getUiAgentBridge();
    const history = bridge.getStageHistory();

    const sync = () => {
      const applied = history
        .entries()
        .slice(0, history.position())
        .filter((entry) => entry.source === "agent" && !entry.reverted);
      setAgentEntries(applied);
    };

    sync();
    const unsub = history.subscribe(sync);
    return () => {
      unsub();
    };
  }, []);

  if (agentEntries.length === 0) {
    return null;
  }

  const handleRevert = async () => {
    setReverting(true);
    try {
      const bridge = getUiAgentBridge();
      const history = bridge.getStageHistory();
      const unrevertable = await history.undoSource("agent");
      if (unrevertable.length > 0) {
        toast.info(
          `Reverted staged edits (${unrevertable.length} redacted or unmounted field could not be restored).`
        );
      } else {
        toast.success("Reverted all staged assistant edits.");
      }
    } finally {
      setReverting(false);
    }
  };

  return (
    <div
      role="status"
      data-testid="staged-changes-banner"
      className="border-b border-reminder/35 bg-reminder/10 px-3 py-2 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-reminder">
          <History className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {agentEntries.length} staged UI{" "}
            {agentEntries.length === 1 ? "edit" : "edits"} (unsaved)
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={reverting}
          onClick={() => void handleRevert()}
          className="h-7 shrink-0 gap-1 border-reminder/40 bg-card px-2 text-[11px] text-foreground hover:bg-muted"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          Revert Staged Changes
        </Button>
      </div>
      <ul className="mt-1.5 space-y-0.5 text-[11px] text-muted-foreground">
        {agentEntries.slice(-3).map((entry) => (
          <li key={entry.id} className="truncate">
            · {describeEntry(entry)}
          </li>
        ))}
      </ul>
    </div>
  );
}
