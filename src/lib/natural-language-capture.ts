import * as chrono from "chrono-node/en";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

export type CaptureEntityKind = "task" | "note";

export interface ParsedQuickCapture {
  kind: CaptureEntityKind;
  rawText: string;
  bodyText: string;
  cleanTitle: string;
  detectedPhrase: string | null;
  /** Span indices inside `bodyText` (after optional `n:` / `t:` prefix) */
  detectedRange: { start: number; end: number } | null;
  remindAtUtcMs: number | null;
  hasExplicitTime: boolean;
  /**
   * Populated when the input contains a temporal phrase that resolves in the
   * past (e.g. "last year", "yesterday", "2 days ago", "Jan 2024", "today at 8am"
   * after 8am). Past phrases are kept intact inside `cleanTitle` and never
   * schedule a reminder.
   */
  ignoredPastPhrase: string | null;
  ignoredPastRange: { start: number; end: number } | null;
  ignoredPastUtcMs: number | null;
}

const NOTE_PREFIX_RE = /^(?:n|note)\s*:\s*/i;
const TASK_PREFIX_RE = /^(?:t|task)\s*:\s*/i;

/** Small clock tolerance so phrases like "right now" or sub-minute rounding still pass. */
const PAST_TOLERANCE_MS = 30_000;

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTH_PATTERN =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const WEEKDAY_PATTERN =
  "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const TIME_SUFFIX_PATTERN =
  "(?:\\s+(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)|\\s+at\\s+(\\d{1,2})(?::(\\d{2}))\\b)?";

const EXPLICIT_PAST_CUE_RE = new RegExp(
  `\\b(?:last\\s+(?:year|month|week|quarter|weekend|night|evening|morning|afternoon|${WEEKDAY_PATTERN}|${MONTH_PATTERN})|yesterday|day\\s+before\\s+yesterday|\\d+\\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\\s+ago)\\b`,
  "i"
);

const EXPLICIT_TODAY_CUE_RE = /\btoday\b/i;

const TIME_OF_DAY_DEFAULT_HOUR: Array<{ re: RegExp; hour: number }> = [
  { re: /\b(?:noon|midday)\b/i, hour: 12 },
  { re: /\bmidnight\b/i, hour: 0 },
  { re: /\bmorning\b/i, hour: 9 },
  { re: /\bafternoon\b/i, hour: 15 },
  { re: /\bevening\b/i, hour: 18 },
  { re: /\b(?:tonight|night)\b/i, hour: 20 },
];

function safeTimezone(timezone: string): string {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return "UTC";
  }
}

function daysInMonth(year: number, monthZeroIndexed: number): number {
  return new Date(year, monthZeroIndexed + 1, 0).getDate();
}

function monthMidpointDay(year: number, monthZeroIndexed: number): number {
  return Math.floor(daysInMonth(year, monthZeroIndexed) / 2);
}

function wallClockToUtcMs(
  year: number,
  monthZeroIndexed: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tz: string
): number {
  const wallClock = new Date(year, monthZeroIndexed, day, hour, minute, second, 0);
  return fromZonedTime(wallClock, tz).getTime();
}

/**
 * Strips the matched temporal span plus any dangling prepositions right before
 * it (e.g. "Renew lease in [June]" -> "Renew lease").
 */
function stripDetectedPhrase(
  source: string,
  start: number,
  end: number
): string {
  const beforeRaw = source.slice(0, start).trimEnd();
  const before = beforeRaw.replace(
    /(?:^|\s)(?:at|on|by|for|in|around|during|near|before|until)(?:\s+the)?$/i,
    ""
  );
  const after = source.slice(end).replace(/^\s*[,;:-]\s*/, " ");
  const joined = `${before} ${after}`.replace(/\s+/g, " ").trim();
  return joined || source.trim();
}

interface ParsedTimeSuffix {
  hour: number;
  minute: number;
  hasExplicitTime: boolean;
}

function parseOptionalTimeSuffix(
  match: RegExpExecArray,
  baseIndex: number,
  defaultHour: number
): ParsedTimeSuffix {
  const h12Raw = match[baseIndex];
  const m12Raw = match[baseIndex + 1];
  const meridiem = match[baseIndex + 2]?.toLowerCase();
  const h24Raw = match[baseIndex + 3];
  const m24Raw = match[baseIndex + 4];

  if (h12Raw && meridiem) {
    let h = Number(h12Raw);
    const m = m12Raw ? Number(m12Raw) : 0;
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (meridiem === "am") {
        h = h === 12 ? 0 : h;
      } else {
        h = h === 12 ? 12 : h + 12;
      }
      return { hour: h, minute: m, hasExplicitTime: true };
    }
  }

  if (h24Raw && m24Raw !== undefined) {
    const h = Number(h24Raw);
    const m = Number(m24Raw);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m, hasExplicitTime: true };
    }
  }

  return { hour: defaultHour, minute: 0, hasExplicitTime: false };
}

interface CustomTemporalCandidate {
  start: number;
  end: number;
  text: string;
  utcMs: number;
  hasExplicitTime: boolean;
}

/**
 * Resolves Monday-anchored week dates (Mon=0 ... Sun=6) in the user's wall clock.
 */
function resolveWeekOffsetDate(
  zonedRef: Date,
  targetIsoDayIndex: number, // 0=Mon, 2=Wed, 4=Fri
  modifier: "last" | "this" | "next" | "bare",
  hour: number,
  minute: number,
  tz: string,
  refUtcMs: number
): number {
  const currentIsoDay = (zonedRef.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const mondayBase = new Date(
    zonedRef.getFullYear(),
    zonedRef.getMonth(),
    zonedRef.getDate() - currentIsoDay
  );

  let weekOffset = 0;
  if (modifier === "last") weekOffset = -7;
  else if (modifier === "next") weekOffset = 7;

  let candidate = new Date(
    mondayBase.getFullYear(),
    mondayBase.getMonth(),
    mondayBase.getDate() + weekOffset + targetIsoDayIndex
  );
  let utcMs = wallClockToUtcMs(
    candidate.getFullYear(),
    candidate.getMonth(),
    candidate.getDate(),
    hour,
    minute,
    0,
    tz
  );

  if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
    candidate = new Date(
      candidate.getFullYear(),
      candidate.getMonth(),
      candidate.getDate() + 7
    );
    utcMs = wallClockToUtcMs(
      candidate.getFullYear(),
      candidate.getMonth(),
      candidate.getDate(),
      hour,
      minute,
      0,
      tz
    );
  }

  return utcMs;
}

function resolveNamedMonthTarget(params: {
  monthIndex: number;
  explicitYear: number | null;
  modifier: "last" | "this" | "next" | "bare";
  dayResolver: (year: number, month: number) => number;
  hour: number;
  minute: number;
  zonedRef: Date;
  tz: string;
  refUtcMs: number;
}): number {
  const {
    monthIndex,
    explicitYear,
    modifier,
    dayResolver,
    hour,
    minute,
    zonedRef,
    tz,
    refUtcMs,
  } = params;
  const refYear = zonedRef.getFullYear();

  let year: number;
  if (explicitYear !== null) {
    year = explicitYear;
  } else if (modifier === "last") {
    year = monthIndex >= zonedRef.getMonth() ? refYear - 1 : refYear;
  } else if (modifier === "next") {
    year = monthIndex <= zonedRef.getMonth() ? refYear + 1 : refYear;
  } else {
    year = refYear;
  }

  let day = dayResolver(year, monthIndex);
  let utcMs = wallClockToUtcMs(year, monthIndex, day, hour, minute, 0, tz);

  if (
    explicitYear === null &&
    (modifier === "bare" || modifier === "next") &&
    utcMs < refUtcMs - PAST_TOLERANCE_MS
  ) {
    year += 1;
    day = dayResolver(year, monthIndex);
    utcMs = wallClockToUtcMs(year, monthIndex, day, hour, minute, 0, tz);
  }

  return utcMs;
}

function parseModifier(raw?: string): "last" | "this" | "next" | "bare" {
  const norm = raw?.trim().toLowerCase();
  if (norm === "last") return "last";
  if (norm === "next") return "next";
  if (norm === "this") return "this";
  return "bare";
}

/**
 * Handles idiomatic natural-language temporal phrases that `chrono-node`
 * either misses completely or parses partially with dangling fragments:
 *
 * - Midpoints: "halfway of tomorrow", "half way through tomorrow", "midday tomorrow",
 *   "halfway of the month", "mid-month", "halfway through June", "mid-June",
 *   "halfway through the week", "midweek", "halfway through the year", "mid-year",
 *   "halfway through Friday"
 * - Boundaries: "end of day / eod", "end of week / eow", "end of month / eom",
 *   "end of June", "end of year / eoy", "start/beginning of next month",
 *   "beginning of June", "early/late June", "1st/15th/last day of next month"
 */
function parseCustomTemporalPhrase(
  bodyText: string,
  zonedRef: Date,
  tz: string,
  referenceNow: Date
): CustomTemporalCandidate | null {
  const refUtcMs = referenceNow.getTime();
  const refYear = zonedRef.getFullYear();
  const refMonth = zonedRef.getMonth();
  const refDay = zonedRef.getDate();

  const MID_PREFIX =
    "(?:(?:in\\s+the\\s+)?middle\\s+of|half[\\s-]?way\\s+(?:of|through|into)|mid(?:day)?(?:\\s+of)?)";

  // 1. Day midpoint: "halfway of tomorrow", "half way through today", "midday tomorrow", "halfway of yesterday"
  const dayMidRe = new RegExp(
    `\\b(?:(?:in\\s+the\\s+)?middle\\s+of|half[\\s-]?way\\s+(?:of|through|into)|mid(?:day)?(?:\\s+of)?)\\s+(today|tomorrow|yesterday)\\b${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const dayMidMatch = dayMidRe.exec(bodyText);
  if (dayMidMatch) {
    const anchor = dayMidMatch[1]!.toLowerCase();
    const dayDelta = anchor === "tomorrow" ? 1 : anchor === "yesterday" ? -1 : 0;
    const { hour, minute } = parseOptionalTimeSuffix(dayMidMatch, 2, 12);
    const targetDate = new Date(refYear, refMonth, refDay + dayDelta);
    const utcMs = wallClockToUtcMs(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      hour,
      minute,
      0,
      tz
    );
    return {
      start: dayMidMatch.index,
      end: dayMidMatch.index + dayMidMatch[0].length,
      text: dayMidMatch[0],
      utcMs,
      hasExplicitTime: true,
    };
  }

  // 2. Weekday midpoint: "halfway through Friday", "middle of next Monday"
  const weekdayMidRe = new RegExp(
    `\\b${MID_PREFIX}\\s+(?:(this|next|last)\\s+)?(${WEEKDAY_PATTERN})\\b${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const weekdayMidMatch = weekdayMidRe.exec(bodyText);
  if (weekdayMidMatch) {
    const modifier = parseModifier(weekdayMidMatch[1]);
    const targetDay = WEEKDAY_INDEX[weekdayMidMatch[2]!.toLowerCase()];
    if (targetDay !== undefined) {
      const { hour, minute } = parseOptionalTimeSuffix(weekdayMidMatch, 3, 12);
      const currentDay = zonedRef.getDay();
      let delta = (targetDay - currentDay + 7) % 7;
      if (modifier === "last") {
        delta = delta === 0 ? -7 : delta - 7;
      } else if (modifier === "next") {
        delta = delta === 0 ? 7 : delta + (delta <= 2 ? 7 : 0);
      }
      let targetDate = new Date(refYear, refMonth, refDay + delta);
      let utcMs = wallClockToUtcMs(
        targetDate.getFullYear(),
        targetDate.getMonth(),
        targetDate.getDate(),
        hour,
        minute,
        0,
        tz
      );
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        targetDate = new Date(refYear, refMonth, refDay + delta + 7);
        utcMs = wallClockToUtcMs(
          targetDate.getFullYear(),
          targetDate.getMonth(),
          targetDate.getDate(),
          hour,
          minute,
          0,
          tz
        );
      }
      return {
        start: weekdayMidMatch.index,
        end: weekdayMidMatch.index + weekdayMidMatch[0].length,
        text: weekdayMidMatch[0],
        utcMs,
        hasExplicitTime: true,
      };
    }
  }

  // 3. Named month midpoint: "halfway of June", "half way through june 2027", "mid-June", "mid June"
  const namedMonthMidRe = new RegExp(
    `\\b(?:(?:(?:in\\s+the\\s+)?middle\\s+of|half[\\s-]?way\\s+(?:of|through|into))\\s+(?:(this|next|last)\\s+)?|mid(?:-|(?<=mid)\\s+)(?:(this|next|last)\\s+)?)(${MONTH_PATTERN})\\b(?:\\s+(20\\d{2})\\b)?${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const namedMonthMidMatch = namedMonthMidRe.exec(bodyText);
  if (namedMonthMidMatch) {
    const modifier = parseModifier(namedMonthMidMatch[1] ?? namedMonthMidMatch[2]);
    const monthIndex = MONTH_INDEX[namedMonthMidMatch[3]!.toLowerCase()];
    const explicitYear = namedMonthMidMatch[4] ? Number(namedMonthMidMatch[4]) : null;
    if (monthIndex !== undefined) {
      const { hour, minute, hasExplicitTime } = parseOptionalTimeSuffix(
        namedMonthMidMatch,
        5,
        9
      );
      const utcMs = resolveNamedMonthTarget({
        monthIndex,
        explicitYear,
        modifier,
        dayResolver: monthMidpointDay,
        hour,
        minute,
        zonedRef,
        tz,
        refUtcMs,
      });
      return {
        start: namedMonthMidMatch.index,
        end: namedMonthMidMatch.index + namedMonthMidMatch[0].length,
        text: namedMonthMidMatch[0],
        utcMs,
        hasExplicitTime,
      };
    }
  }

  // 4. Relative period midpoint: month / week / year ("halfway of the month", "mid-month", "midweek", "mid-year", "mid-2027")
  const periodMidRe = new RegExp(
    `\\b(?:(?:(?:in\\s+the\\s+)?middle\\s+of|half[\\s-]?way\\s+(?:of|through|into))\\s+(?:(the|this|next|last)\\s+)?(week|month|year|20\\d{2})|mid[-\\s]?(week|month|year|20\\d{2})|mid\\s+(this|next|last)\\s+(week|month|year))\\b${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const periodMidMatch = periodMidRe.exec(bodyText);
  if (periodMidMatch) {
    const rawMod = periodMidMatch[1] ?? periodMidMatch[4];
    const unit = (periodMidMatch[2] ?? periodMidMatch[3] ?? periodMidMatch[5] ?? "").toLowerCase();
    const modifier = parseModifier(rawMod);
    const { hour, minute, hasExplicitTime } = parseOptionalTimeSuffix(
      periodMidMatch,
      6,
      9
    );

    let utcMs: number | null = null;
    if (unit === "week") {
      utcMs = resolveWeekOffsetDate(zonedRef, 2, modifier, hour, minute, tz, refUtcMs);
    } else if (unit === "month") {
      let targetYear = refYear;
      let targetMonth =
        modifier === "next"
          ? refMonth + 1
          : modifier === "last"
            ? refMonth - 1
            : refMonth;
      const d = new Date(targetYear, targetMonth, 1);
      targetYear = d.getFullYear();
      targetMonth = d.getMonth();
      let midDay = monthMidpointDay(targetYear, targetMonth);
      utcMs = wallClockToUtcMs(targetYear, targetMonth, midDay, hour, minute, 0, tz);
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        const nextM = new Date(targetYear, targetMonth + 1, 1);
        midDay = monthMidpointDay(nextM.getFullYear(), nextM.getMonth());
        utcMs = wallClockToUtcMs(
          nextM.getFullYear(),
          nextM.getMonth(),
          midDay,
          hour,
          minute,
          0,
          tz
        );
      }
    } else if (unit === "year") {
      let targetYear =
        modifier === "next"
          ? refYear + 1
          : modifier === "last"
            ? refYear - 1
            : refYear;
      utcMs = wallClockToUtcMs(targetYear, 6, 1, hour, minute, 0, tz);
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        targetYear += 1;
        utcMs = wallClockToUtcMs(targetYear, 6, 1, hour, minute, 0, tz);
      }
    } else if (/^20\d{2}$/.test(unit)) {
      utcMs = wallClockToUtcMs(Number(unit), 6, 1, hour, minute, 0, tz);
    }

    if (utcMs !== null) {
      return {
        start: periodMidMatch.index,
        end: periodMidMatch.index + periodMidMatch[0].length,
        text: periodMidMatch[0],
        utcMs,
        hasExplicitTime,
      };
    }
  }

  // 5. Boundary of named month: "start/beginning/end/last day of June [2027]", "early/late June [2027]"
  const namedMonthBoundRe = new RegExp(
    `\\b(?:(start|beginning|end|last\\s+day)\\s+of|(early|late))\\s+(?:(this|next|last)\\s+)?(${MONTH_PATTERN})\\b(?:\\s+(20\\d{2})\\b)?${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const namedMonthBoundMatch = namedMonthBoundRe.exec(bodyText);
  if (namedMonthBoundMatch) {
    const bound = (namedMonthBoundMatch[1] ?? namedMonthBoundMatch[2] ?? "")
      .toLowerCase()
      .replace(/\s+/g, " ");
    const modifier = parseModifier(namedMonthBoundMatch[3]);
    const monthIndex = MONTH_INDEX[namedMonthBoundMatch[4]!.toLowerCase()];
    const explicitYear = namedMonthBoundMatch[5]
      ? Number(namedMonthBoundMatch[5])
      : null;
    if (monthIndex !== undefined) {
      const { hour, minute, hasExplicitTime } = parseOptionalTimeSuffix(
        namedMonthBoundMatch,
        6,
        9
      );
      const dayResolver =
        bound === "end" || bound === "last day"
          ? (y: number, m: number) => daysInMonth(y, m)
          : bound === "late"
            ? () => 25
            : () => 1;
      const utcMs = resolveNamedMonthTarget({
        monthIndex,
        explicitYear,
        modifier,
        dayResolver,
        hour,
        minute,
        zonedRef,
        tz,
        refUtcMs,
      });
      return {
        start: namedMonthBoundMatch.index,
        end: namedMonthBoundMatch.index + namedMonthBoundMatch[0].length,
        text: namedMonthBoundMatch[0],
        utcMs,
        hasExplicitTime,
      };
    }
  }

  // 6. Ordinal day of month: "1st of next month", "15th of this month", "first of next month"
  const ordinalMonthRe = new RegExp(
    `\\b(?:(first)|([1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?)\\s+(?:day\\s+)?of\\s+(the|this|next|last)\\s+month\\b${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const ordinalMonthMatch = ordinalMonthRe.exec(bodyText);
  if (ordinalMonthMatch) {
    const dayNum = ordinalMonthMatch[1] ? 1 : Number(ordinalMonthMatch[2]);
    const modifier = parseModifier(ordinalMonthMatch[3]);
    const { hour, minute, hasExplicitTime } = parseOptionalTimeSuffix(
      ordinalMonthMatch,
      4,
      9
    );
    const baseMonth =
      modifier === "next"
        ? refMonth + 1
        : modifier === "last"
          ? refMonth - 1
          : refMonth;
    const d = new Date(refYear, baseMonth, 1);
    const maxDay = daysInMonth(d.getFullYear(), d.getMonth());
    if (dayNum >= 1 && dayNum <= maxDay) {
      let utcMs = wallClockToUtcMs(
        d.getFullYear(),
        d.getMonth(),
        dayNum,
        hour,
        minute,
        0,
        tz
      );
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        const nextD = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        const clampedDay = Math.min(
          dayNum,
          daysInMonth(nextD.getFullYear(), nextD.getMonth())
        );
        utcMs = wallClockToUtcMs(
          nextD.getFullYear(),
          nextD.getMonth(),
          clampedDay,
          hour,
          minute,
          0,
          tz
        );
      }
      return {
        start: ordinalMonthMatch.index,
        end: ordinalMonthMatch.index + ordinalMonthMatch[0].length,
        text: ordinalMonthMatch[0],
        utcMs,
        hasExplicitTime,
      };
    }
  }

  // 7. Boundary of relative periods: end/start/beginning of day/tomorrow/week/month/year & eod/eow/eom/eoy
  const periodBoundRe = new RegExp(
    `\\b(?:(start|beginning|end|last\\s+day)\\s+of\\s+(?:(the|this|next|last)\\s+)?(day|today|tomorrow|yesterday|week|month|year)|(eod|eow|eom|eoy))\\b${TIME_SUFFIX_PATTERN}`,
    "i"
  );
  const periodBoundMatch = periodBoundRe.exec(bodyText);
  if (periodBoundMatch) {
    const shorthand = periodBoundMatch[4]?.toLowerCase();
    const kind = shorthand
      ? "end"
      : periodBoundMatch[1]!.toLowerCase().replace(/\s+/g, " ");
    const modifier = shorthand ? "bare" : parseModifier(periodBoundMatch[2]);
    const unit = shorthand
      ? shorthand === "eod"
        ? "day"
        : shorthand === "eow"
          ? "week"
          : shorthand === "eom"
            ? "month"
            : "year"
      : periodBoundMatch[3]!.toLowerCase();

    const defaultHour =
      (kind === "end" && (unit === "day" || unit === "today" || unit === "tomorrow" || unit === "yesterday" || unit === "week"))
        ? 17
        : 9;
    const { hour, minute, hasExplicitTime } = parseOptionalTimeSuffix(
      periodBoundMatch,
      5,
      defaultHour
    );

    let utcMs: number | null = null;
    if (unit === "day" || unit === "today" || unit === "tomorrow" || unit === "yesterday") {
      const dayDelta = unit === "tomorrow" ? 1 : unit === "yesterday" ? -1 : 0;
      const targetD = new Date(refYear, refMonth, refDay + dayDelta);
      const effectiveHour = kind === "start" || kind === "beginning" ? (hasExplicitTime ? hour : 9) : hour;
      utcMs = wallClockToUtcMs(
        targetD.getFullYear(),
        targetD.getMonth(),
        targetD.getDate(),
        effectiveHour,
        minute,
        0,
        tz
      );
      if (unit === "day" && modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        const nextD = new Date(refYear, refMonth, refDay + 1);
        utcMs = wallClockToUtcMs(
          nextD.getFullYear(),
          nextD.getMonth(),
          nextD.getDate(),
          effectiveHour,
          minute,
          0,
          tz
        );
      }
    } else if (unit === "week") {
      const targetIsoDay = kind === "start" || kind === "beginning" ? 0 : 4; // Mon or Fri
      utcMs = resolveWeekOffsetDate(
        zonedRef,
        targetIsoDay,
        modifier,
        hour,
        minute,
        tz,
        refUtcMs
      );
    } else if (unit === "month") {
      const baseMonth =
        modifier === "next"
          ? refMonth + 1
          : modifier === "last"
            ? refMonth - 1
            : refMonth;
      const d = new Date(refYear, baseMonth, 1);
      const day =
        kind === "end" || kind === "last day"
          ? daysInMonth(d.getFullYear(), d.getMonth())
          : 1;
      utcMs = wallClockToUtcMs(
        d.getFullYear(),
        d.getMonth(),
        day,
        hour,
        minute,
        0,
        tz
      );
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        const nextD = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        const nextDay =
          kind === "end" || kind === "last day"
            ? daysInMonth(nextD.getFullYear(), nextD.getMonth())
            : 1;
        utcMs = wallClockToUtcMs(
          nextD.getFullYear(),
          nextD.getMonth(),
          nextDay,
          hour,
          minute,
          0,
          tz
        );
      }
    } else if (unit === "year") {
      let targetYear =
        modifier === "next"
          ? refYear + 1
          : modifier === "last"
            ? refYear - 1
            : refYear;
      const monthIdx = kind === "end" || kind === "last day" ? 11 : 0;
      const day = kind === "end" || kind === "last day" ? 31 : 1;
      utcMs = wallClockToUtcMs(targetYear, monthIdx, day, hour, minute, 0, tz);
      if (modifier === "bare" && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        targetYear += 1;
        utcMs = wallClockToUtcMs(targetYear, monthIdx, day, hour, minute, 0, tz);
      }
    }

    if (utcMs !== null) {
      return {
        start: periodBoundMatch.index,
        end: periodBoundMatch.index + periodBoundMatch[0].length,
        text: periodBoundMatch[0],
        utcMs,
        hasExplicitTime: hasExplicitTime || defaultHour === 17,
      };
    }
  }

  // 8. Idiomatic clock phrases: "half past 3 [pm]", "quarter past 10", "quarter to 5 [pm]"
  const clockIdiomRe =
    /\b(?:(today|tomorrow)\s+)?(?:at\s+)?(half\s+past|quarter\s+past|quarter\s+to)\s+(\d{1,2})(?:\s*(am|pm))?\b/i;
  const clockIdiomMatch = clockIdiomRe.exec(bodyText);
  if (clockIdiomMatch) {
    const dayWord = clockIdiomMatch[1]?.toLowerCase();
    const idiom = clockIdiomMatch[2]!.toLowerCase().replace(/\s+/g, " ");
    const rawHour = Number(clockIdiomMatch[3]);
    const meridiem = clockIdiomMatch[4]?.toLowerCase();
    if (rawHour >= 1 && rawHour <= 12) {
      let hour24 = rawHour;
      if (meridiem === "am") {
        hour24 = rawHour === 12 ? 0 : rawHour;
      } else if (meridiem === "pm") {
        hour24 = rawHour === 12 ? 12 : rawHour + 12;
      } else if (rawHour >= 1 && rawHour <= 7) {
        // Unqualified "half past 3" in daytime usually means 15:30 if 03:30 is past
        hour24 = rawHour + 12;
      }
      let minute = 0;
      if (idiom === "half past") {
        minute = 30;
      } else if (idiom === "quarter past") {
        minute = 15;
      } else {
        // "quarter to H" => (H - 1):45
        hour24 = (hour24 + 23) % 24;
        minute = 45;
      }
      const dayDelta = dayWord === "tomorrow" ? 1 : 0;
      let targetD = new Date(refYear, refMonth, refDay + dayDelta);
      let utcMs = wallClockToUtcMs(
        targetD.getFullYear(),
        targetD.getMonth(),
        targetD.getDate(),
        hour24,
        minute,
        0,
        tz
      );
      if (!dayWord && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
        targetD = new Date(refYear, refMonth, refDay + 1);
        utcMs = wallClockToUtcMs(
          targetD.getFullYear(),
          targetD.getMonth(),
          targetD.getDate(),
          hour24,
          minute,
          0,
          tz
        );
      }
      return {
        start: clockIdiomMatch.index,
        end: clockIdiomMatch.index + clockIdiomMatch[0].length,
        text: clockIdiomMatch[0],
        utcMs,
        hasExplicitTime: true,
      };
    }
  }

  return null;
}

function resolveTimeOfDayHour(phrase: string): number | null {
  for (const { re, hour } of TIME_OF_DAY_DEFAULT_HOUR) {
    if (re.test(phrase)) return hour;
  }
  return null;
}

/**
 * Pure natural-language parser for Global Quick Capture (`⌘K`) and inline
 * Task/Note capture bars.
 *
 * - Supports `n:` / `note:` and `t:` / `task:` prefixes.
 * - Understands rich everyday idioms (`halfway of tomorrow`, `halfway of the month`,
 *   `mid-June`, `end of week`, `start of next month`, `in 30 minutes`, etc.)
 *   strictly in the user's IANA timezone.
 * - Never schedules reminders in the past (`last year`, `yesterday`, `2 days ago`,
 *   `last Friday`, `Jan 2024`, or earlier times today): preserves the original
 *   title text untouched and exposes `ignoredPastPhrase` for calm UI feedback.
 */
export function parseQuickCapture(
  rawInput: string,
  timezone: string,
  options: {
    defaultKind?: CaptureEntityKind;
    referenceNow?: Date;
  } = {}
): ParsedQuickCapture {
  const tz = safeTimezone(timezone);
  const referenceNow = options.referenceNow ?? new Date();
  const refUtcMs = referenceNow.getTime();

  let kind: CaptureEntityKind = options.defaultKind ?? "task";
  let bodyText = rawInput;

  const noteMatch = NOTE_PREFIX_RE.exec(rawInput);
  if (noteMatch) {
    kind = "note";
    bodyText = rawInput.slice(noteMatch[0].length);
  } else {
    const taskMatch = TASK_PREFIX_RE.exec(rawInput);
    if (taskMatch) {
      kind = "task";
      bodyText = rawInput.slice(taskMatch[0].length);
    }
  }

  const trimmedBody = bodyText.trim();
  const emptyBase = {
    kind,
    rawText: rawInput,
    bodyText,
    cleanTitle: trimmedBody,
    detectedPhrase: null,
    detectedRange: null,
    remindAtUtcMs: null,
    hasExplicitTime: false,
    ignoredPastPhrase: null,
    ignoredPastRange: null,
    ignoredPastUtcMs: null,
  } satisfies ParsedQuickCapture;

  if (!trimmedBody) {
    return { ...emptyBase, cleanTitle: "" };
  }

  // Anchor wall-clock resolution strictly in the user's IANA timezone
  const zonedReference = toZonedTime(referenceNow, tz);

  // 1. Try rich idiomatic temporal expressions first (midpoints, boundaries, ordinals)
  const custom = parseCustomTemporalPhrase(bodyText, zonedReference, tz, referenceNow);
  if (custom) {
    if (Number.isNaN(custom.utcMs)) {
      return emptyBase;
    }
    if (custom.utcMs < refUtcMs - PAST_TOLERANCE_MS) {
      return {
        ...emptyBase,
        ignoredPastPhrase: custom.text,
        ignoredPastRange: { start: custom.start, end: custom.end },
        ignoredPastUtcMs: custom.utcMs,
      };
    }
    return {
      ...emptyBase,
      cleanTitle: stripDetectedPhrase(bodyText, custom.start, custom.end),
      detectedPhrase: custom.text,
      detectedRange: { start: custom.start, end: custom.end },
      remindAtUtcMs: custom.utcMs,
      hasExplicitTime: custom.hasExplicitTime,
    };
  }

  // 2. Fall back to chrono-node/en.
  // When an explicit past cue ("last year", "last Friday", "yesterday", "2 days ago")
  // or explicit "today" appears, disable `forwardDate` so chrono does not silently
  // rewrite past words like "last Friday" into next week.
  const hasExplicitPastCue = EXPLICIT_PAST_CUE_RE.test(bodyText);
  const results = chrono.parse(
    bodyText,
    zonedReference,
    hasExplicitPastCue ? {} : { forwardDate: true }
  );

  if (results.length === 0) {
    return emptyBase;
  }

  const first = results[0]!;
  const matchedText = first.text;
  const start = first.index;
  const end = first.index + matchedText.length;

  const hasExplicitTime =
    first.start.isCertain("hour") || first.start.isCertain("minute");
  const timeOfDayHour = !hasExplicitTime
    ? resolveTimeOfDayHour(matchedText)
    : null;

  const year = first.start.get("year") ?? zonedReference.getFullYear();
  const month = first.start.get("month") ?? zonedReference.getMonth() + 1;
  const day = first.start.get("day") ?? zonedReference.getDate();

  let hour = hasExplicitTime
    ? (first.start.get("hour") ?? 9)
    : (timeOfDayHour ?? 9);
  let minute = hasExplicitTime ? (first.start.get("minute") ?? 0) : 0;
  const second = first.start.isCertain("second")
    ? (first.start.get("second") ?? 0)
    : 0;

  let utcMs: number;
  if (first.start.isCertain("timezoneOffset")) {
    utcMs = first.start.date().getTime();
  } else {
    utcMs = wallClockToUtcMs(year, month - 1, day, hour, minute, second, tz);
  }

  // Bare "today" (e.g. "Pay bill today") typed after 9:00 AM local time should
  // pick a helpful later-today slot rather than resolving to 9:00 AM in the past.
  const isBareToday =
    !hasExplicitTime &&
    timeOfDayHour === null &&
    !hasExplicitPastCue &&
    EXPLICIT_TODAY_CUE_RE.test(matchedText) &&
    year === zonedReference.getFullYear() &&
    month - 1 === zonedReference.getMonth() &&
    day === zonedReference.getDate();

  if (isBareToday && utcMs < refUtcMs - PAST_TOLERANCE_MS) {
    const refHour = zonedReference.getHours();
    const refMin = zonedReference.getMinutes();
    if (refHour < 21) {
      hour = Math.min(21, refHour + 1);
      minute = 0;
    } else if (refHour < 23 || (refHour === 23 && refMin < 30)) {
      const bumped = new Date(
        year,
        month - 1,
        day,
        refHour,
        refMin + 30,
        0,
        0
      );
      if (bumped.getDate() === day) {
        hour = bumped.getHours();
        minute = bumped.getMinutes();
      } else {
        hour = 23;
        minute = 55;
      }
    } else {
      hour = 23;
      minute = 55;
    }
    utcMs = wallClockToUtcMs(year, month - 1, day, hour, minute, 0, tz);
  }

  if (Number.isNaN(utcMs)) {
    return emptyBase;
  }

  // Never schedule a reminder in the past — preserve the user's original wording
  // and flag the ignored past phrase so the UI can explain why.
  if (utcMs < refUtcMs - PAST_TOLERANCE_MS) {
    return {
      ...emptyBase,
      ignoredPastPhrase: matchedText,
      ignoredPastRange: { start, end },
      ignoredPastUtcMs: utcMs,
    };
  }

  const cleanTitle = stripDetectedPhrase(bodyText, start, end);

  return {
    ...emptyBase,
    cleanTitle,
    detectedPhrase: matchedText,
    detectedRange: { start, end },
    remindAtUtcMs: utcMs,
    hasExplicitTime: hasExplicitTime || timeOfDayHour !== null,
  };
}
