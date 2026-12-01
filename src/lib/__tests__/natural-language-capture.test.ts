import { formatInTimeZone } from "date-fns-tz";
import { describe, expect, it } from "vitest";
import { parseQuickCapture } from "@/lib/natural-language-capture";

describe("parseQuickCapture (natural-language idioms, past-date rejection & IANA timezone)", () => {
  // Reference: Tue 2026-12-01 10:00:00 UTC (13:00 EAT in Africa/Kampala)
  const referenceNow = new Date(Date.UTC(2026, 11, 1, 10, 0, 0));

  it("extracts natural-language time for tasks in the user's IANA timezone", () => {
    const parsed = parseQuickCapture(
      "Pay Umeme bill tomorrow 9am",
      "Africa/Kampala",
      { referenceNow }
    );

    expect(parsed.kind).toBe("task");
    expect(parsed.cleanTitle).toBe("Pay Umeme bill");
    expect(parsed.detectedPhrase?.toLowerCase()).toContain("tomorrow");
    expect(parsed.detectedRange).not.toBeNull();
    expect(parsed.remindAtUtcMs).not.toBeNull();
    expect(parsed.ignoredPastPhrase).toBeNull();

    // Tomorrow in Africa/Kampala is 2026-12-02 09:00 EAT === 2026-12-02 06:00 UTC
    const localFormatted = formatInTimeZone(
      parsed.remindAtUtcMs!,
      "Africa/Kampala",
      "yyyy-MM-dd HH:mm"
    );
    expect(localFormatted).toBe("2026-12-02 09:00");
    expect(new Date(parsed.remindAtUtcMs!).toISOString()).toBe(
      "2026-12-02T06:00:00.000Z"
    );
  });

  it("switches to note mode on n: prefix and extracts reminder date", () => {
    const parsed = parseQuickCapture(
      "n: Renewal code for fiber router tomorrow 10:30am",
      "America/New_York",
      { referenceNow }
    );

    expect(parsed.kind).toBe("note");
    expect(parsed.cleanTitle).toBe("Renewal code for fiber router");
    expect(parsed.remindAtUtcMs).not.toBeNull();

    const localFormatted = formatInTimeZone(
      parsed.remindAtUtcMs!,
      "America/New_York",
      "yyyy-MM-dd HH:mm"
    );
    expect(localFormatted).toBe("2026-12-02 10:30");
  });

  it("parses halfway/midpoint expressions for tomorrow, month, named months, week, and year", () => {
    const cases: Array<[string, string, string]> = [
      ["Pay bill halfway of tomorrow", "Pay bill", "2026-12-02 12:00"],
      ["Pay bill half way of tomorrow", "Pay bill", "2026-12-02 12:00"],
      ["Pay bill halfway through tomorrow", "Pay bill", "2026-12-02 12:00"],
      ["Pay bill midday tomorrow", "Pay bill", "2026-12-02 12:00"],
      ["Pay bill halfway of tomorrow at 3pm", "Pay bill", "2026-12-02 15:00"],
      ["Review budget halfway of the month", "Review budget", "2026-12-15 09:00"],
      ["Review budget mid month", "Review budget", "2026-12-15 09:00"],
      ["Review budget mid-month", "Review budget", "2026-12-15 09:00"],
      ["Renew lease halfway through June", "Renew lease", "2027-06-15 09:00"],
      ["Renew lease half way of june", "Renew lease", "2027-06-15 09:00"],
      ["Renew lease mid june", "Renew lease", "2027-06-15 09:00"],
      ["Renew lease mid-June at 2:30pm", "Renew lease", "2027-06-15 14:30"],
      ["Plan trip halfway of February 2027", "Plan trip", "2027-02-14 09:00"],
      ["Call mom halfway through the week", "Call mom", "2026-12-02 09:00"],
      ["Call mom halfway through next week", "Call mom", "2026-12-09 09:00"],
      ["Call mom halfway through the year", "Call mom", "2027-07-01 09:00"],
      ["Call mom mid year", "Call mom", "2027-07-01 09:00"],
      ["Call mom halfway through Friday", "Call mom", "2026-12-04 12:00"],
    ];

    for (const [input, expectedTitle, expectedLocal] of cases) {
      const parsed = parseQuickCapture(input, "Africa/Kampala", { referenceNow });
      expect(parsed.cleanTitle, input).toBe(expectedTitle);
      expect(parsed.ignoredPastPhrase, input).toBeNull();
      expect(parsed.remindAtUtcMs, input).not.toBeNull();
      expect(
        formatInTimeZone(parsed.remindAtUtcMs!, "Africa/Kampala", "yyyy-MM-dd HH:mm"),
        input
      ).toBe(expectedLocal);
    }
  });

  it("rolls bare 'halfway of the month' forward to next month when past the 15th", () => {
    // Sun 2026-12-20 10:00 UTC (13:00 EAT)
    const lateMonthRef = new Date(Date.UTC(2026, 11, 20, 10, 0, 0));
    const bare = parseQuickCapture("Audit halfway of the month", "Africa/Kampala", {
      referenceNow: lateMonthRef,
    });
    expect(bare.cleanTitle).toBe("Audit");
    expect(
      formatInTimeZone(bare.remindAtUtcMs!, "Africa/Kampala", "yyyy-MM-dd HH:mm")
    ).toBe("2027-01-15 09:00");

    // Explicit "this month" when already past the 15th is flagged as past
    const explicitThis = parseQuickCapture(
      "Audit halfway of this month",
      "Africa/Kampala",
      { referenceNow: lateMonthRef }
    );
    expect(explicitThis.remindAtUtcMs).toBeNull();
    expect(explicitThis.cleanTitle).toBe("Audit halfway of this month");
    expect(explicitThis.ignoredPastPhrase).toBe("halfway of this month");
  });

  it("parses boundary, ordinal, clock idioms, and strips dangling prepositions cleanly", () => {
    const cases: Array<[string, string, string]> = [
      ["Renew lease in June", "Renew lease", "2027-06-01 09:00"],
      ["Review budget in May", "Review budget", "2027-05-01 09:00"],
      ["Review report by Friday", "Review report", "2026-12-04 09:00"],
      ["Ship release end of week", "Ship release", "2026-12-04 17:00"],
      ["Ship release eow", "Ship release", "2026-12-04 17:00"],
      ["Ship release eod", "Ship release", "2026-12-01 17:00"],
      ["Ship release end of the month", "Ship release", "2026-12-31 09:00"],
      ["Ship release start of next month", "Ship release", "2027-01-01 09:00"],
      ["Ship release beginning of June", "Ship release", "2027-06-01 09:00"],
      ["Ship release end of June", "Ship release", "2027-06-30 09:00"],
      ["Ship release late June", "Ship release", "2027-06-25 09:00"],
      ["Pay rent 1st of next month", "Pay rent", "2027-01-01 09:00"],
      ["Pay rent 15th of next month", "Pay rent", "2027-01-15 09:00"],
      ["Meet at half past 3", "Meet", "2026-12-01 15:30"],
      ["Call Alex at quarter to 5pm", "Call Alex", "2026-12-01 16:45"],
      ["Call mom tonight", "Call mom", "2026-12-01 20:00"],
      ["Pay bill today", "Pay bill", "2026-12-01 14:00"],
      ["Call Alex tomorrow evening", "Call Alex", "2026-12-02 18:00"],
    ];

    for (const [input, expectedTitle, expectedLocal] of cases) {
      const parsed = parseQuickCapture(input, "Africa/Kampala", { referenceNow });
      expect(parsed.cleanTitle, input).toBe(expectedTitle);
      expect(parsed.remindAtUtcMs, input).not.toBeNull();
      expect(
        formatInTimeZone(parsed.remindAtUtcMs!, "Africa/Kampala", "yyyy-MM-dd HH:mm"),
        input
      ).toBe(expectedLocal);
    }
  });

  it("refuses past temporal phrases, preserves the original title, and reports ignoredPastPhrase", () => {
    const pastInputs = [
      ["Review taxes last year", "last year"],
      ["Review report yesterday", "yesterday"],
      ["Sync notes 2 days ago", "2 days ago"],
      ["Notes from last Friday", "last Friday"],
      ["Doctor appointment Jan 2024", "Jan 2024"],
      ["Submit report today at 8am", "today at 8am"],
      ["Retrospective halfway of last month", "halfway of last month"],
      ["Summary end of last year", "end of last year"],
      ["Audit halfway of today", "halfway of today"],
    ] as const;

    for (const [input, expectedPastFragment] of pastInputs) {
      const parsed = parseQuickCapture(input, "Africa/Kampala", { referenceNow });
      expect(parsed.remindAtUtcMs, input).toBeNull();
      expect(parsed.detectedPhrase, input).toBeNull();
      expect(parsed.cleanTitle, input).toBe(input);
      expect(parsed.ignoredPastPhrase?.toLowerCase(), input).toBe(
        expectedPastFragment.toLowerCase()
      );
      expect(parsed.ignoredPastUtcMs, input).not.toBeNull();
      expect(parsed.ignoredPastUtcMs!, input).toBeLessThan(referenceNow.getTime());
    }

    const pastNote = parseQuickCapture(
      "n: Budget retrospective from last year",
      "Africa/Kampala",
      { referenceNow }
    );
    expect(pastNote.kind).toBe("note");
    expect(pastNote.cleanTitle).toBe("Budget retrospective from last year");
    expect(pastNote.remindAtUtcMs).toBeNull();
    expect(pastNote.ignoredPastPhrase).toBe("last year");
  });

  it("keeps plain tasks, plain notes, and modal 'may' sentences quiet", () => {
    for (const text of [
      "Draft Q1 roadmap outline",
      "I may call Alex",
      "May need to review budget",
    ]) {
      const plainTask = parseQuickCapture(text, "UTC", { referenceNow });
      expect(plainTask.kind).toBe("task");
      expect(plainTask.cleanTitle).toBe(text);
      expect(plainTask.detectedPhrase).toBeNull();
      expect(plainTask.remindAtUtcMs).toBeNull();
      expect(plainTask.ignoredPastPhrase).toBeNull();
    }

    const plainNote = parseQuickCapture(
      "n: Meeting notes from design sync",
      "UTC",
      { referenceNow }
    );
    expect(plainNote.kind).toBe("note");
    expect(plainNote.cleanTitle).toBe("Meeting notes from design sync");
    expect(plainNote.detectedPhrase).toBeNull();
    expect(plainNote.remindAtUtcMs).toBeNull();
  });

  it("respects explicit defaultKind toggle override when no prefix is typed", () => {
    const parsed = parseQuickCapture("Architecture ideas", "UTC", {
      defaultKind: "note",
      referenceNow,
    });

    expect(parsed.kind).toBe("note");
    expect(parsed.cleanTitle).toBe("Architecture ideas");
  });
});
