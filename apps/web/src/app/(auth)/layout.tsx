import Link from "next/link";
import { BrandLogo } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { APP_NAME } from "@/lib/constants";

export default function AuthLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex h-12 items-center justify-between border-b border-border px-4 md:px-6">
        <Link
          href="/login"
          className="inline-flex items-center text-foreground"
        >
          <BrandLogo height={22} priority />
        </Link>
        <ThemeToggle compact />
      </header>

      <main
        data-agent-hidden
        className="flex flex-1 items-center justify-center px-4 py-10"
      >
        <div className="w-full max-w-[380px]">{children}</div>
      </main>

      <footer className="border-t border-border px-4 py-3 text-center text-[11px] text-muted-foreground">
        <span>{APP_NAME} · Calm personal &amp; shared productivity</span>
      </footer>
    </div>
  );
}
