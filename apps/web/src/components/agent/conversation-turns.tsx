"use client";

import { useState, type ReactNode } from "react";
import type { UIMessage } from "ai";
import { ChevronDown, ChevronUp, Copy } from "lucide-react";
import { toast } from "sonner";
import { AgentButton } from "@/components/ui-agent";

/** Always visible on touch; on hover-capable devices it appears with the reply under the pointer or focus. */
const QUIET_ACTION = "min-h-0 shrink-0 text-muted-foreground transition-opacity [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/reply:opacity-100 group-focus-within/reply:opacity-100";

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied.`);
  } catch {
    toast.error(`Couldn’t copy the ${label.toLowerCase()}.`);
  }
}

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
        const reply = responses.map(promptText).join("\n\n").trim();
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
                    onClick={() => void copyText(text, "Prompt")}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                  </AgentButton>
                ) : null}
                <div className="min-w-0 max-w-[88%]">{renderMessage(prompt)}</div>
              </div>
            ) : null}

            {responses.length > 0 ? (
              <div className="group/reply">
                {!isCollapsed ? <div className="space-y-3">{responses.map(renderMessage)}</div> : null}
                <div className="-ml-1.5 flex h-7 items-center">
                  {reply && !isCollapsed ? (
                    <AgentButton
                      key="copy"
                      type="button"
                      variant="ghost"
                      aria-label="Copy reply"
                      title="Copy reply"
                      className={`size-7 p-0 ${QUIET_ACTION}`}
                      onClick={() => void copyText(reply, "Reply")}
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                    </AgentButton>
                  ) : null}
                  {!latest ? (
                    // One button in both states, so keyboard focus survives the toggle.
                    <AgentButton
                      key="toggle"
                      type="button"
                      variant="ghost"
                      aria-expanded={!isCollapsed}
                      aria-label={`${isCollapsed ? "Show" : "Hide"} response to ${preview || "earlier prompt"}`}
                      title={isCollapsed ? "Show this reply" : "Hide this reply"}
                      className={isCollapsed
                        ? "h-7 min-h-0 max-w-full gap-1 px-1.5 text-[11px] font-normal text-muted-foreground"
                        : `size-7 p-0 ${QUIET_ACTION}`}
                      onClick={() => toggleCollapsed(id)}
                    >
                      {isCollapsed ? <ChevronDown className="size-3 shrink-0" aria-hidden="true" /> : <ChevronUp className="size-3.5" aria-hidden="true" />}
                      {isCollapsed ? <span className="truncate">Response to {preview || "earlier prompt"}</span> : null}
                    </AgentButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
