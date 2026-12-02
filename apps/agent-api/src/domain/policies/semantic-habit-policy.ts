import type { HabitCheckInProposalStatus } from "@repo/contracts";

export const EVENING_CUTOFF_HOUR = 19;

export interface UncompletedHabitSuggestion {
  readonly suggestedStatus: Extract<
    HabitCheckInProposalStatus,
    "missed" | "remind_later"
  >;
  readonly reasoning: string;
  readonly suggestedReminderHourLocal: number | null;
}

/**
 * Pure time- and cadence-aware policy for phrases like
 * "I haven't learnt any new word today":
 * - Late evening (>= 19:00 local time) OR past date -> `'missed'`
 * - Earlier in the day (< 19:00 local time) -> `'remind_later'` (defaulting to
 *   preferredTime if still ahead, else 20:00 local time) so the user can still
 *   complete the habit instead of falsely recording a miss.
 */
export function suggestUncompletedHabitStatus(input: {
  readonly dateKey: string;
  readonly todayDateKey: string;
  readonly nowLocalHour: number;
  readonly preferredTime?: string | null;
}): UncompletedHabitSuggestion {
  if (input.dateKey < input.todayDateKey) {
    return {
      suggestedStatus: "missed",
      reasoning: "Past date — cannot schedule a reminder for a day already over.",
      suggestedReminderHourLocal: null,
    };
  }

  if (input.nowLocalHour >= EVENING_CUTOFF_HOUR) {
    return {
      suggestedStatus: "missed",
      reasoning: `Late evening (${input.nowLocalHour}:00 local) — defaulting to Missed (editable on card).`,
      suggestedReminderHourLocal: null,
    };
  }

  let preferredHour: number | null = null;
  if (input.preferredTime && /^\d{2}:\d{2}$/.test(input.preferredTime)) {
    const parsedHour = Number.parseInt(input.preferredTime.slice(0, 2), 10);
    if (Number.isFinite(parsedHour) && parsedHour > input.nowLocalHour) {
      preferredHour = parsedHour;
    }
  }

  const reminderHour = preferredHour ?? Math.max(input.nowLocalHour + 2, 20);
  const clampedReminderHour = Math.min(22, reminderHour);

  return {
    suggestedStatus: "remind_later",
    reasoning: `Day is still underway (${input.nowLocalHour}:00 local) — suggesting Remind Later at ${String(clampedReminderHour).padStart(2, "0")}:00 instead of Missed.`,
    suggestedReminderHourLocal: clampedReminderHour,
  };
}

export function normalizeHabitMatchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SimpleHabitRef {
  readonly id: string;
  readonly title: string;
}

/**
 * Matches a requested habit label (e.g. from rollover instructions) against a
 * list of existing user habits cleanly (exact -> substring -> word overlap).
 */
export function matchHabitByName<T extends SimpleHabitRef>(
  query: string,
  candidates: readonly T[]
): T | null {
  const normalizedQuery = normalizeHabitMatchText(query);
  if (!normalizedQuery) return null;

  for (const candidate of candidates) {
    if (normalizeHabitMatchText(candidate.title) === normalizedQuery) {
      return candidate;
    }
  }

  for (const candidate of candidates) {
    const normalizedTitle = normalizeHabitMatchText(candidate.title);
    if (
      normalizedTitle.includes(normalizedQuery) ||
      normalizedQuery.includes(normalizedTitle)
    ) {
      return candidate;
    }
  }

  const queryWords = new Set(
    normalizedQuery.split(" ").filter((w) => w.length >= 3)
  );
  if (queryWords.size === 0) return null;

  let best: T | null = null;
  let bestScore = 0;

  for (const candidate of candidates) {
    const words = normalizeHabitMatchText(candidate.title)
      .split(" ")
      .filter((w) => w.length >= 3);
    if (words.length === 0) continue;
    let overlap = 0;
    for (const w of words) {
      if (queryWords.has(w)) overlap += 1;
    }
    const score = overlap / Math.max(words.length, queryWords.size);
    if (score >= 0.5 && score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}
