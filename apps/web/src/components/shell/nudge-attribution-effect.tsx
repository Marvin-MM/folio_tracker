"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ULID_REGEX } from "@repo/contracts";

/**
 * Fallback nudge click attribution for iOS/Safari cold PWA launches where the
 * Service Worker background fetch may not complete before navigation.
 */
export function NudgeAttributionEffect() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const processedRef = useRef<Set<string>>(new Set());

  const nudgeId = searchParams.get("nudgeId");

  useEffect(() => {
    if (!nudgeId) return;

    const cleanParams = new URLSearchParams(searchParams.toString());
    cleanParams.delete("nudgeId");
    const qs = cleanParams.toString();
    const cleanUrl = qs ? `${pathname}?${qs}` : pathname;

    if (!processedRef.current.has(nudgeId) && ULID_REGEX.test(nudgeId)) {
      processedRef.current.add(nudgeId);
      void fetch("/api/nudges/opened", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nudgeId }),
      }).catch(() => undefined);
    }

    router.replace(cleanUrl, { scroll: false });
  }, [nudgeId, pathname, router, searchParams]);

  return null;
}
