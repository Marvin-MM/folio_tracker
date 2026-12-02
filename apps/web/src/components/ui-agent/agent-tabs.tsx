"use client";

import type { ComponentProps, ReactNode } from "react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { cn } from "@/lib/utils";

export interface AgentTabDefinition {
  readonly value: string;
  readonly label: string;
  readonly badge?: ReactNode;
  readonly content?: ReactNode;
  readonly disabled?: boolean;
}

export interface AgentTabsProps
  extends Omit<ComponentProps<typeof Tabs>, "children"> {
  ariaLabel: string;
  tabs: readonly AgentTabDefinition[];
  listClassName?: string;
  tabClassName?: string;
  panelClassName?: string;
  className?: string;
}

export function AgentTabs({
  ariaLabel,
  tabs,
  listClassName,
  tabClassName,
  panelClassName,
  className,
  ...props
}: AgentTabsProps) {
  const hasAnyPanels = tabs.some((tab) => tab.content !== undefined);

  return (
    <Tabs {...props} className={cn("flex flex-col gap-2", className)}>
      <TabsList
        aria-label={ariaLabel}
        className={cn(
          "inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border border-border bg-muted p-0.5",
          listClassName
        )}
      >
        {tabs.map((tab) => (
          <TabsTab
            key={tab.value}
            value={tab.value}
            disabled={tab.disabled}
            className={cn(
              "mira-row inline-flex items-center justify-center gap-1.5 rounded px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-selected:bg-card data-selected:text-foreground data-selected:shadow-xs data-disabled:opacity-45",
              tabClassName
            )}
          >
            <span>{tab.label}</span>
            {tab.badge}
          </TabsTab>
        ))}
      </TabsList>
      {hasAnyPanels
        ? tabs.map((tab) => (
            <TabsPanel
              key={tab.value}
              value={tab.value}
              className={cn(
                "text-xs text-foreground outline-none",
                panelClassName
              )}
            >
              {tab.content}
            </TabsPanel>
          ))
        : null}
    </Tabs>
  );
}
