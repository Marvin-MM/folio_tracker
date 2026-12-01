import s from "./landing.module.css";

interface FilamentCanopyProps {
  inverted?: boolean;
}

const FILAMENT_PATHS = [
  "M 40 -10 C 260 65, 480 120, 665 360",
  "M 145 -10 C 335 72, 520 135, 682 360",
  "M 275 -10 C 425 80, 560 148, 700 360",
  "M 425 -10 C 520 90, 610 165, 718 360",
  "M 575 -10 C 625 98, 675 180, 736 360",
  "M 720 -10 C 728 110, 740 205, 750 360",
  "M 865 -10 C 815 98, 775 180, 764 360",
  "M 1015 -10 C 920 90, 830 165, 782 360",
  "M 1165 -10 C 1015 80, 880 148, 800 360",
  "M 1295 -10 C 1105 72, 920 135, 818 360",
  "M 1400 -10 C 1180 65, 960 120, 835 360",
] as const;

const TRACER_INDICES = [0, 2, 4, 6, 8, 10] as const;

/**
 * Lightweight, theme-adaptive vector filament stream inspired by editorial
 * ink contours. Adapts natively to Warm Paper (Light) and Carbon Ink (Dark)
 * without raster fetches or CSS filter hacks, and animates purely with
 * stroke-dashoffset while visible in the viewport.
 */
export function FilamentCanopy({ inverted = false }: FilamentCanopyProps) {
  const gradId = inverted ? "folio-fil-fade-inv" : "folio-fil-fade";
  return (
    <svg
      viewBox="0 0 1440 360"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={inverted ? s.filamentSvgInverted : s.filamentSvg}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.06" />
          <stop offset="35%" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="82%" stopColor="currentColor" stopOpacity="0.16" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#${gradId})`} strokeWidth="1.25">
        {FILAMENT_PATHS.map((d, index) => (
          <path
            key={index}
            d={d}
            className={index % 3 === 1 ? s.filamentAccent : undefined}
          />
        ))}
      </g>
      <g fill="none" strokeLinecap="round" className={s.tracerGroup}>
        {TRACER_INDICES.map((pathIndex, tracerIdx) => (
          <path
            key={pathIndex}
            d={FILAMENT_PATHS[pathIndex]}
            pathLength={100}
            className={
              tracerIdx % 2 === 0 ? s.tracerOchre : s.tracerDone
            }
            style={{ animationDelay: `${tracerIdx * 0.65}s` }}
          />
        ))}
      </g>
    </svg>
  );
}

const DOT_RINGS = [
  { r: 58, count: 16, size: 1.5, opacity: 0.25 },
  { r: 86, count: 24, size: 1.75, opacity: 0.34 },
  { r: 114, count: 32, size: 1.9, opacity: 0.44 },
  { r: 142, count: 40, size: 1.75, opacity: 0.32 },
] as const;

/**
 * Vector concentric dot-matrix & orbital ring sculpture for the Blueprints
 * section. Replaces the static 50 KB purple raster with a crisp, theme-native
 * Warm Paper / Carbon Ink vector centerpiece that rotates smoothly via GPU
 * transforms across Chrome, Safari, and Firefox.
 */
export function OrbitSculpture() {
  return (
    <svg
      viewBox="0 0 420 420"
      aria-hidden="true"
      className={s.orbitSvg}
    >
      <defs>
        <radialGradient id="folio-orbit-core" cx="50%" cy="46%" r="50%">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.10" />
          <stop offset="68%" stopColor="currentColor" stopOpacity="0.03" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>

      <circle cx="210" cy="210" r="158" fill="url(#folio-orbit-core)" />

      {/* Outer slow clockwise orbital ring */}
      <g className={s.orbitRingOuter}>
        <circle
          cx="210"
          cy="210"
          r="176"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.18"
          strokeWidth="1"
          strokeDasharray="4 6"
        />
        <circle
          cx="210"
          cy="210"
          r="164"
          fill="none"
          stroke="var(--accent-primary)"
          strokeOpacity="0.48"
          strokeWidth="1.5"
          strokeDasharray="68 240 42 180"
          strokeLinecap="round"
        />
        <circle cx="374" cy="210" r="4" fill="var(--accent-primary)" />
        <circle cx="46" cy="210" r="3" fill="var(--accent-done)" />
      </g>

      {/* Inner counter-rotating accent ring */}
      <g className={s.orbitRingInner}>
        <circle
          cx="210"
          cy="210"
          r="152"
          fill="none"
          stroke="var(--accent-done)"
          strokeOpacity="0.45"
          strokeWidth="1.4"
          strokeDasharray="54 220 36 160"
          strokeLinecap="round"
        />
        <circle cx="210" cy="58" r="3.5" fill="var(--accent-collab)" />
      </g>

      {/* Concentric dot-matrix core */}
      <g className={s.orbitDots} fill="currentColor">
        <circle cx="210" cy="210" r="4.5" fill="var(--accent-primary)" />
        {DOT_RINGS.map((ring) =>
          Array.from({ length: ring.count }, (_, idx) => {
            const angle = (idx / ring.count) * Math.PI * 2;
            const cx = Number((210 + Math.cos(angle) * ring.r).toFixed(1));
            const cy = Number((210 + Math.sin(angle) * ring.r).toFixed(1));
            return (
              <circle
                key={`${ring.r}-${idx}`}
                cx={cx}
                cy={cy}
                r={ring.size}
                opacity={ring.opacity}
              />
            );
          }),
        )}
      </g>
    </svg>
  );
}
