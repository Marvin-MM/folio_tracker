"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellRing, Cpu, Shield } from "lucide-react";
import { cn } from "@/lib/utils";

const ADMIN_NAV_ITEMS = [
  {
    href: "/app/admin",
    label: "Platform Ops",
    icon: Shield,
    matchExact: true,
  },
  {
    href: "/app/admin/ai",
    label: "AI Control Plane",
    icon: Cpu,
    matchExact: false,
  },
  {
    href: "/app/admin/nudges",
    label: "Daily Nudges",
    icon: BellRing,
    matchExact: false,
  },
] as const;

export function AdminSubnav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Admin sections"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-muted/35 px-4 py-1.5 md:px-6"
    >
      {ADMIN_NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.matchExact
          ? pathname === item.href
          : pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "mira-row inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors",
              active
                ? "border-border bg-card text-foreground shadow-2xs"
                : "border-transparent text-muted-foreground hover:bg-card/60 hover:text-foreground"
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
