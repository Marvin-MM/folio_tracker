"use client";

import { useEffect, type ReactNode } from "react";
import { DEFAULT_AUTHENTICATED_PATH } from "@/lib/constants";
import { WORKSPACE_EXPLORE } from "@/lib/discovery-path";

export function PublicPage({ children }: { children: ReactNode }) {
  useEffect(() => {
    function enterWorkspace() {
      if (!(navigator as Navigator & { standalone?: boolean }).standalone &&
          !matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay)").matches) return;
      const { pathname: path, search, hash } = window.location;
      if (path === "/") window.location.replace(DEFAULT_AUTHENTICATED_PATH);
      else if (path === "/explore") window.location.replace(WORKSPACE_EXPLORE);
      else if (path.startsWith("/ops/") || path.startsWith("/u/")) {
        window.location.replace(`/app/explore${path}${search}${hash}`);
      }
    }
    enterWorkspace();
    window.addEventListener("pageshow", enterWorkspace);
    return () => window.removeEventListener("pageshow", enterWorkspace);
  }, []);

  return (
    <>
      <div className="folio-public-page">{children}</div>
      <div className="folio-standalone-entry">
        <a href={DEFAULT_AUTHENTICATED_PATH}>Open Folio</a>
      </div>
    </>
  );
}
