/**
 * The date and time as the user sees them. Models take "today" and "tomorrow"
 * from this text, so it must never carry the UTC date: for part of every day the
 * two calendars disagree, and a reminder would land on the wrong day.
 */
function partsIn(timeZone: string, instantMs: number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(instantMs));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return { weekday: get("weekday"), dateKey: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Calendar arithmetic on the date itself, so days with 23 or 25 hours cannot shift it. */
function dayAfter(dateKey: string, days: number): string {
  const date = new Date(Date.parse(`${dateKey}T12:00:00Z`) + days * 86_400_000);
  const { weekday, dateKey: next } = partsIn("UTC", date.getTime());
  return `${weekday} ${next}`;
}

export function describeLocalNow(nowIso: string, timeZone: string): string[] {
  const instantMs = Date.parse(nowIso);
  let zone = timeZone;
  let now: ReturnType<typeof partsIn>;
  try {
    now = partsIn(zone, instantMs);
  } catch {
    zone = "UTC";
    now = partsIn(zone, instantMs);
  }
  return [
    `- Local time now: ${now.weekday} ${now.dateKey}, ${now.time} (${zone})`,
    `- Local dates: today = ${now.weekday} ${now.dateKey}; tomorrow = ${dayAfter(now.dateKey, 1)}; then ${[2, 3, 4, 5, 6].map((days) => dayAfter(now.dateKey, days)).join(", ")}. Always use these dates for relative words such as "tomorrow" or "on Friday".`,
  ];
}
