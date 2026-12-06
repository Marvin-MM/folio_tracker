"use client";

import { useState, type ReactNode } from "react";
import type { UIMessage } from "ai";
import { ChevronDown, Copy } from "lucide-react";
import { toast } from "sonner";
import { AgentButton } from "@/components/ui-agent";
import { cn } from "@/lib/utils";

function promptText(message: UIMessage) {
  return message.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
}

export function ConversationTurns({ messages, renderMessage }: {
  messages: readonly UIMessage[];
  renderMessage: (message: UIMessage) => ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const turns: { id: string; prompt?: UIMessage; responses: UIMessage[] }[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ id: message.id, prompt: message, responses: [] });
    else {
      if (!turns.length) turns.push({ id: message.id, responses: [] });
      turns.at(-1)!.responses.push(message);
    }
  }
  const latestId = turns.at(-1)?.id;

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div aria-label="Conversation turns" className="space-y-4">
      {turns.map(({ id, prompt, responses }) => {
        const text = prompt ? promptText(prompt) : "";
        const preview = text.replace(/\s+/g, " ").trim();
        const latest = id === latestId;
        const isCollapsed = !latest && collapsed.includes(id);

        return (
          <div key={id} className="space-y-2">
            {prompt ? (
              <div className="group/prompt flex min-w-0 items-start justify-end gap-1">
                {text.trim() ? (
                  <AgentButton
                    type="button"
                    variant="ghost"
                    aria-label="Copy prompt"
                    title="Copy prompt"
                    className="size-8 min-h-0 shrink-0 p-0 transition-opacity [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/prompt:opacity-100 group-focus-within/prompt:opacity-100"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(text);
                        toast.success("Prompt copied.");
                      } catch {
                        toast.error("Couldn’t copy the prompt.");
                      }
                    }}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                  </AgentButton>
                ) : null}
                <div className="min-w-0 max-w-[88%]">{renderMessage(prompt)}</div>
              </div>
            ) : null}

            {responses.length > 0 ? (
              <div className="space-y-1.5">
                {!latest ? (
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleCollapsed(id)}
                    className="inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <ChevronDown
                      aria-hidden="true"
                      className={cn("size-3 shrink-0 transition-transform", isCollapsed && "-rotate-90")}
                    />
                    <span className="truncate">
                      {isCollapsed ? `Response to ${preview || "earlier prompt"}` : `Hide response to ${preview || "earlier prompt"}`}
                    </span>
                  </button>
                ) : null}
                {!isCollapsed ? (
                  <div className="space-y-2">{responses.map(renderMessage)}</div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
