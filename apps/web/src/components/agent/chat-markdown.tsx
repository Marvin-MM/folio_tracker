"use client";

import { memo, useMemo } from "react";
import { SafeMarkdown } from "@/components/operations/safe-markdown";
import { cn } from "@/lib/utils";
import { repairStreamingMarkdown, splitMarkdownBlocks } from "./streaming-markdown";

const MarkdownBlock = memo(function MarkdownBlock({ content }: { readonly content: string }) {
  return <SafeMarkdown content={content} variant="chat" allowLinks={false} />;
});

/** Panda's reply text. Finished blocks stay put while the last one is still being written. */
export function ChatMarkdown({ content, streaming = false }: { readonly content: string; readonly streaming?: boolean }) {
  const blocks = useMemo(() => splitMarkdownBlocks(content), [content]);
  return (
    <div className={cn("min-w-0 space-y-2.5", streaming && "panda-writing")}>
      {blocks.map((block, index) => (
        // Blocks are append-only while streaming, so the index is a stable identity.
        <MarkdownBlock key={index} content={streaming && index === blocks.length - 1 ? repairStreamingMarkdown(block) : block} />
      ))}
    </div>
  );
}
