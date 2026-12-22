"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { describeSandboxedUiViolations, findSandboxedUiViolations, type SandboxedUiResult, type StreamedSandboxedUi } from "@repo/contracts";
import { Loader2, MessageSquareText, RotateCw, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  SANDBOX_IFRAME_SANDBOX,
  buildPreviewSrcDoc,
  buildPreviewUpdate,
  buildSandboxedSrcDoc,
  buildThemeUpdate,
  clampWidgetHeight,
  parseSandboxMessage,
  readHostThemeVars,
} from "../sandboxed-ui";

export interface SandboxedIntelligentWidgetProps {
  readonly widget: SandboxedUiResult;
  /** Called only after the user clicks the host-rendered "Ask Panda" chip. */
  readonly onSendPrompt?: (text: string) => void;
  readonly disabled?: boolean;
}

function BlockedWidget({ message }: { readonly message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 border-l-2 border-overdue py-0.5 pl-3 text-xs text-foreground">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-overdue" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}

function WidgetCaption({ title, building = false }: { readonly title: string; readonly building?: boolean }) {
  return (
    <figcaption className="flex items-center justify-between gap-2">
      <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">{title}</span>
      <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground" title="Runs isolated from your account, with no internet access">
        {building ? <Loader2 className="size-3 animate-spin" aria-hidden="true" /> : <ShieldCheck className="size-3 text-done" aria-hidden="true" />}
        {building ? "Building" : "Sandboxed"}
      </span>
    </figcaption>
  );
}

/**
 * Live preview of a widget while Panda is still writing it: markup and styles
 * only, in a frame whose policy refuses every script the model wrote.
 */
function WidgetPreview({ widget, onHeight }: { readonly widget: Extract<StreamedSandboxedUi, { status: "streaming" }>; readonly onHeight: (height: number) => void }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(120);
  const [srcDoc] = useState(() => buildPreviewSrcDoc({
    theme: readHostThemeVars(), hostOrigin: window.location.origin, nonce: crypto.randomUUID().replaceAll("-", ""),
  }));

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== "null") return;
      const message = parseSandboxMessage(event.data);
      if (message?.kind === "ready") setReady(true);
      if (message?.kind === "resize") {
        // Only ever grow while building, so the reply does not jump around.
        setHeight((current) => Math.max(current, clampWidgetHeight(message.height)));
        onHeight(clampWidgetHeight(message.height));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onHeight]);

  useEffect(() => {
    if (ready) iframeRef.current?.contentWindow?.postMessage(buildPreviewUpdate(widget), "*");
  }, [ready, widget]);

  return (
    <figure data-testid="sandboxed-widget-preview" aria-busy="true" className="min-w-0 space-y-2 text-xs">
      <WidgetCaption title={widget.title} building />
      <div className="relative">
        <iframe
          ref={iframeRef}
          title={`${widget.title} (building)`}
          sandbox={SANDBOX_IFRAME_SANDBOX}
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          tabIndex={-1}
          className="pointer-events-none block w-full rounded-lg bg-card ring-1 ring-border transition-[height] duration-200 motion-reduce:transition-none"
          style={{ height }}
        />
        {!widget.html ? <div aria-hidden="true" className="panda-shimmer absolute inset-3 rounded-md" /> : null}
      </div>
    </figure>
  );
}

/** Renders the `data-sandboxed-ui` message part in whichever state it is in. */
export function StreamedWidget({ widget, onSendPrompt, disabled }: {
  readonly widget: StreamedSandboxedUi;
  readonly onSendPrompt?: (text: string) => void;
  readonly disabled?: boolean;
}) {
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  if (widget.status === "blocked") return <BlockedWidget message={widget.message} />;
  if (widget.status === "streaming") return <WidgetPreview widget={widget} onHeight={setPreviewHeight} />;
  return (
    <SandboxedIntelligentWidget
      widget={previewHeight ? { ...widget, initialHeight: previewHeight } : widget}
      onSendPrompt={onSendPrompt}
      disabled={disabled}
    />
  );
}

/**
 * Pillar 3: renders model-generated UI inside an opaque-origin sandbox. The
 * widget can never reach Folio's DOM, cookies, storage, or network; its only
 * channel back is a validated `sendPrompt` request that the user confirms.
 */
export function SandboxedIntelligentWidget({ widget, onSendPrompt, disabled }: SandboxedIntelligentWidgetProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(() => clampWidgetHeight(widget.initialHeight));
  const [error, setError] = useState<string | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  // Identity of the code itself: re-parsing a saved message must not reload a widget the user is using.
  const source = JSON.stringify([widget.title, widget.css, widget.html, widget.jsFunctions, widget.jsExpressions]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const violations = useMemo(() => findSandboxedUiViolations(widget), [source]);
  const srcDoc = useMemo(
    () => buildSandboxedSrcDoc(widget, { theme: readHostThemeVars(), hostOrigin: window.location.origin }),
    // Rebuild only for a new widget or an explicit reload; theme changes are pushed live below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, revision],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current?.contentWindow;
      // Opaque-origin sandbox: the sender must be this exact frame and report origin "null".
      if (!frame || event.source !== frame || event.origin !== "null") return;
      const message = parseSandboxMessage(event.data);
      if (!message) return;
      if (message.kind === "resize") setHeight(clampWidgetHeight(message.height));
      else if (message.kind === "error") setError(message.message || "Unknown error");
      else if (message.kind === "prompt") setPendingPrompt(message.text);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      iframeRef.current?.contentWindow?.postMessage(buildThemeUpdate(readHostThemeVars()), "*");
    });
    observer.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => observer.disconnect();
  }, []);

  if (violations.length > 0) {
    return <BlockedWidget message={`This interactive view was blocked because it tried to ${describeSandboxedUiViolations(violations)}.`} />;
  }

  return (
    <figure data-testid="sandboxed-widget" className="min-w-0 space-y-2 text-xs">
      <WidgetCaption title={widget.title} />
      <iframe
        key={revision}
        ref={iframeRef}
        title={widget.title}
        sandbox={SANDBOX_IFRAME_SANDBOX}
        srcDoc={srcDoc}
        referrerPolicy="no-referrer"
        className="block w-full rounded-lg bg-card ring-1 ring-border"
        style={{ height }}
      />
      {error ? (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-overdue/40 bg-overdue/10 px-2 py-1.5 text-[11px]">
          <span className="min-w-0 text-foreground">This view hit an error: <span className="text-muted-foreground">{error}</span></span>
          <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 gap-1 px-2 text-[11px]" onClick={() => { setError(null); setRevision((value) => value + 1); }}>
            <RotateCw className="size-3" aria-hidden="true" />
            Reload
          </Button>
        </div>
      ) : null}
      {pendingPrompt && onSendPrompt ? (
        <div data-testid="sandbox-prompt-chip" className="flex items-center gap-2 rounded-md border border-collab/35 bg-collab/10 px-2 py-1.5">
          <MessageSquareText className="size-3.5 shrink-0 text-collab" aria-hidden="true" />
          <span className="min-w-0 flex-1 text-[11px] text-foreground [overflow-wrap:anywhere]">{pendingPrompt}</span>
          <Button
            type="button"
            size="sm"
            className="h-7 shrink-0 px-2 text-[11px]"
            disabled={disabled}
            onClick={() => {
              const text = pendingPrompt;
              setPendingPrompt(null);
              onSendPrompt(text);
            }}
          >
            Ask Panda
          </Button>
          <button type="button" aria-label="Dismiss suggestion" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => setPendingPrompt(null)}>
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </figure>
  );
}
