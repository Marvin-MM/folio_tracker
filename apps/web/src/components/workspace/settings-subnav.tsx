"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { ViewHeader } from "./view-header";

const SETTINGS_TABS = [
  { href: "/app/settings", label: "General" },
  { href: "/app/settings/notifications", label: "Notifications & Push" },
] as const;

export function SettingsPageHeader({ subtitle, meta }: { subtitle: string; meta?: string }) {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-30 shrink-0 border-b border-border bg-background">
      <ViewHeader title="Settings" subtitle={subtitle} meta={meta} sticky={false} />
      <nav aria-label="Settings sections" className="mx-auto flex w-full max-w-2xl items-center gap-1 px-4 py-2 md:px-6">
      {SETTINGS_TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "mira-row inline-flex items-center rounded-md px-2.5 text-xs transition-colors",
              active
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            )}
          >
            {tab.label}
          </Link>
        );
      })}
      </nav>
    </header>
  );
}
