"use client";

import { useEffect } from "react";
import { registerFolioWorker } from "@/lib/pwa-registration";

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;

    let registration: ServiceWorkerRegistration | undefined;
    let inFlight = false;
    let lastCheck = 0;
    async function check() {
      if (inFlight) return;
      const current = registration;
      const hasWorker = current?.active || current?.waiting || current?.installing;
      if (hasWorker && Date.now() - lastCheck < 60_000) return;
      inFlight = true;
      lastCheck = Date.now();
      try {
        if (hasWorker) await current.update();
        else registration = await registerFolioWorker();
      } catch {
        // Another online or foreground event can retry an unsuccessful check.
      } finally {
        inFlight = false;
      }
    }
    function onReturn() {
      if (document.visibilityState === "visible") void check();
    }

    void check();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("pageshow", onReturn);
    window.addEventListener("online", check);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("pageshow", onReturn);
      window.removeEventListener("online", check);
    };
  }, []);

  return null;
}
