"use client";

import type { ComponentProps, ReactNode } from "react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { cn } from "@/lib/utils";

export interface AgentTabDefinition {
  readonly value: string;
  readonly label: string;
  readonly content: ReactNode;
  readonly disabled?: boolean;
}

export interface AgentTabsProps
  extends Omit<ComponentProps<typeof Tabs>, "children"> {
  ariaLabel: string;
  tabs: readonly AgentTabDefinition[];
  listClassName?: string;
  panelClassName?: string;
  className?: string;
}

export function AgentTabs({
  ariaLabel,
  tabs,
  listClassName,
  panelClassName,
  className,
  ...props
}: AgentTabsProps) {
  return (
    <Tabs {...props} className={cn("flex flex-col gap-2", className)}>
      <TabsList
        aria-label={ariaLabel}
        className={cn(
          "inline-flex w-fit items-center gap-1 rounded-md border border-border bg-muted p-0.5",
          listClassName
        )}
      >
        {tabs.map((tab) => (
          <TabsTab
            key={tab.value}
            value={tab.value}
            disabled={tab.disabled}
            className="mira-row inline-flex items-center justify-center rounded px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-selected:bg-card data-selected:text-foreground data-selected:shadow-xs data-disabled:opacity-45"
          >
            {tab.label}
          </TabsTab>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsPanel
          key={tab.value}
          value={tab.value}
          className={cn("text-xs text-foreground outline-none", panelClassName)}
        >
          {tab.content}
        </TabsPanel>
      ))}
    </Tabs>
  );
}
