import { APP_NAME } from "@/lib/constants";
import { cn } from "@/lib/utils";

/** Natural pixel ratio of `public/logo/folio-wordmark-{light,dark}.png` (656x200). */
const WORDMARK_ASPECT = 656 / 200;

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Standalone Folio icon mark (transparent background, automatic Light/Dark theme swap
 * via CSS so there is zero hydration flicker or client JS needed).
 */
export function BrandMark({ size = 22, className }: BrandMarkProps) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex shrink-0 items-center justify-center select-none", className)}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo/folio-mark-light.png"
        alt=""
        width={size}
        height={size}
        decoding="async"
        className="block size-full object-contain dark:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo/folio-mark-dark.png"
        alt=""
        width={size}
        height={size}
        decoding="async"
        className="hidden size-full object-contain dark:block"
      />
    </span>
  );
}

interface BrandLogoProps {
  /** Rendered height in CSS pixels (width scales proportionally at 3.28:1). */
  height?: number;
  /** Set true when the enclosing link already has an explicit `aria-label`. */
  decorative?: boolean;
  /** Eager-load above-the-fold logos (navbar, sidebar). */
  priority?: boolean;
  className?: string;
}

/**
 * Full Folio logo + wordmark lockup (`folio-wordmark-{light,dark}.png`, transparent bg).
 * Renders a single screen-reader label (`sr-only`) unless marked `decorative`, preventing
 * duplicate announcements across light/dark theme image pairs.
 */
export function BrandLogo({
  height = 22,
  decorative = false,
  priority = false,
  className,
}: BrandLogoProps) {
  const width = Math.round(height * WORDMARK_ASPECT);
  const fetchPriority = priority ? "high" : undefined;

  return (
    <span
      className={cn("inline-flex shrink-0 items-center select-none", className)}
      style={{ width, height }}
    >
      {!decorative ? <span className="sr-only">{APP_NAME}</span> : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo/folio-wordmark-light.png"
        alt=""
        aria-hidden="true"
        width={width}
        height={height}
        decoding="async"
        fetchPriority={fetchPriority}
        className="block h-full w-auto object-contain dark:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo/folio-wordmark-dark.png"
        alt=""
        aria-hidden="true"
        width={width}
        height={height}
        decoding="async"
        fetchPriority={fetchPriority}
        className="hidden h-full w-auto object-contain dark:block"
      />
    </span>
  );
}
