"use client";

import { useEffect, useRef } from "react";
import { Menu, X } from "lucide-react";
import s from "./landing.module.css";

const sections = [
  ["How it works", "#how-it-works"],
  ["Panda", "#panda"],
  ["Your day", "#your-day"],
  ["Features", "#features"],
  ["Questions", "#questions"],
] as const;

export function SectionLinks() {
  return sections.map(([label, href]) => (
    <a key={href} href={href} data-section-link={href.slice(1)}>
      {label}
    </a>
  ));
}

export function MobileNav() {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    function outside(event: Event) {
      if (element && !element.contains(event.target as Node))
        element.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (element?.open && event.key === "Escape") {
        element.open = false;
        element.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <details ref={menu} className={s.mobileNav}>
      <summary aria-label="Navigation menu">
        <Menu size={20} />
        <X size={20} />
      </summary>
      <nav
        aria-label="Mobile landing navigation"
        onClick={(event) => {
          if ((event.target as Element).closest("a") && menu.current)
            menu.current.open = false;
        }}
      >
        <SectionLinks />
        <a href="/login">Sign in</a>
      </nav>
    </details>
  );
}

/**
 * Progressive landing motion & performance controller:
 * 1. Observes below-the-fold `[data-reveal]` elements once without ever hiding
 *    server-rendered HTML when JS is absent or reduced motion is preferred.
 * 2. Toggles `[data-in-view]` on `[data-ambient]` sections and pauses all
 *    ambient loops when offscreen or when the browser tab is hidden.
 * 3. Updates sticky navbar scroll state (`[data-scrolled]`) and active nav
 *    anchor (`[data-active]`) strictly via IntersectionObserver (zero scroll listeners).
 */
export function LandingMotion() {
  useEffect(() => {
    const page = document.querySelector<HTMLElement>("[data-folio-landing]");
    if (!page || !("IntersectionObserver" in window)) return;

    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let revealObserver: IntersectionObserver | undefined;
    let ambientObserver: IntersectionObserver | undefined;
    let sentinelObserver: IntersectionObserver | undefined;
    let sectionObserver: IntersectionObserver | undefined;

    function syncVisibility() {
      if (document.hidden) {
        page?.setAttribute("data-tab-hidden", "true");
      } else {
        page?.removeAttribute("data-tab-hidden");
      }
    }

    function setupObservers() {
      revealObserver?.disconnect();
      ambientObserver?.disconnect();
      sentinelObserver?.disconnect();
      sectionObserver?.disconnect();

      // Header scroll elevation sentinel & hero-top active nav reset
      const navLinks = page?.querySelectorAll<HTMLAnchorElement>(
        "[data-section-link]",
      );
      const clearActiveNav = () => {
        navLinks?.forEach((link) => link.removeAttribute("data-active"));
      };

      const sentinel = page?.querySelector("[data-hero-sentinel]");
      const header = page?.querySelector<HTMLElement>("header");
      if (sentinel && header) {
        sentinelObserver = new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (!entry) return;
            if (entry.isIntersecting) {
              header.removeAttribute("data-scrolled");
              clearActiveNav();
            } else {
              header.setAttribute("data-scrolled", "true");
            }
          },
          { threshold: 0 },
        );
        sentinelObserver.observe(sentinel);
      }

      // Active section nav highlighting
      const trackedSections = sections
        .map(([, href]) => document.getElementById(href.slice(1)))
        .filter((el): el is HTMLElement => el !== null);
      if (navLinks && navLinks.length > 0 && trackedSections.length > 0) {
        const activeIds = new Set<string>();
        sectionObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                activeIds.add(entry.target.id);
              } else {
                activeIds.delete(entry.target.id);
              }
            }
            if (activeIds.size === 0) {
              if (window.scrollY < 160) {
                clearActiveNav();
              }
              return;
            }
            const activeId =
              sections
                .map(([, href]) => href.slice(1))
                .find((id) => activeIds.has(id)) ?? null;
            navLinks.forEach((link) => {
              if (activeId && link.dataset.sectionLink === activeId) {
                link.setAttribute("data-active", "true");
              } else {
                link.removeAttribute("data-active");
              }
            });
          },
          { rootMargin: "-32% 0px -56% 0px", threshold: 0 },
        );
        trackedSections.forEach((el) => sectionObserver?.observe(el));
      }

      if (preference.matches) {
        page?.removeAttribute("data-motion-ready");
        page?.querySelectorAll("[data-reveal]").forEach((el) => {
          el.setAttribute("data-entered", "");
        });
        page?.querySelectorAll("[data-ambient]").forEach((el) => {
          el.removeAttribute("data-in-view");
        });
        return;
      }

      // Mark elements already above or inside the viewport before enabling reveal hiding
      const viewportH = window.innerHeight || 800;
      const revealEls = page?.querySelectorAll<HTMLElement>(
        "[data-reveal]:not([data-entered])",
      );
      revealEls?.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.top < viewportH * 1.14) {
          // Already on screen from the server: keep it as it is instead of dimming and replaying it.
          el.setAttribute("data-entered", "still");
        }
      });

      page?.setAttribute("data-motion-ready", "true");

      revealObserver = new IntersectionObserver(
        (entries, current) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.setAttribute("data-entered", "");
            current.unobserve(entry.target);
          }
        },
        // Start just before an element scrolls in, so nobody meets an empty section.
        { rootMargin: "0px 0px 14% 0px", threshold: 0 },
      );

      page
        ?.querySelectorAll("[data-reveal]:not([data-entered])")
        .forEach((el) => revealObserver?.observe(el));

      // Pause ambient GPU animations whenever their section leaves the viewport
      ambientObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.setAttribute("data-in-view", "true");
            } else {
              entry.target.removeAttribute("data-in-view");
            }
          }
        },
        { rootMargin: "120px 0px 120px 0px", threshold: 0 },
      );
      page
        ?.querySelectorAll("[data-ambient]")
        .forEach((el) => ambientObserver?.observe(el));
    }

    syncVisibility();
    setupObservers();
    document.addEventListener("visibilitychange", syncVisibility);
    preference.addEventListener("change", setupObservers);

    return () => {
      revealObserver?.disconnect();
      ambientObserver?.disconnect();
      sentinelObserver?.disconnect();
      sectionObserver?.disconnect();
      document.removeEventListener("visibilitychange", syncVisibility);
      preference.removeEventListener("change", setupObservers);
    };
  }, []);

  return null;
}
