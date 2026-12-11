import { describe, expect, it } from "vitest";
import { SYSTEM_NUDGE_CATEGORIES } from "@repo/contracts";
import { normalizeCronTickMs } from "../../inngest-client";
import {
  computeNextBackoffState,
  evaluateNudgeEligibility,
  generateNudgeCandidates,
  NUDGE_BODY_MAX_LEN,
  NUDGE_TEMPLATE_CATALOG,
  NUDGE_TITLE_MAX_LEN,
  renderNudgeMessage,
  scoreCandidates,
  selectAndRenderBestNudge,
  type NudgeHistoryEntry,
  type NudgePreferenceSnapshot,
  type NudgeWorkspaceSnapshot,
} from "../nudge-engine";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function makePrefs(
  overrides: Partial<NudgePreferenceSnapshot> = {}
): NudgePreferenceSnapshot {
  return {
    enabled: true,
    preferredLocalHour: null,
    tone: "balanced",
    privacyMode: false,
    ignoredStreak: 0,
    nextEligibleAt: null,
    autoPausedAt: null,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<NudgeWorkspaceSnapshot> = {}
): NudgeWorkspaceSnapshot {
  return {
    habits: {
      totalActiveCount: 2,
      scheduledTodayCount: 2,
      doneTodayCount: 1,
      remainingTodayCount: 1,
      topStreakAtRisk: { title: "Morning Meditation", streakDays: 6 },
      topRemainingHabitTitle: "Morning Meditation",
    },
    tasks: {
      totalOpenCount: 3,
      dueTodayCount: 2,
      overdueCount: 1,
      completedTodayCount: 0,
      topTaskTitle: "Submit Q4 Tax Filing",
    },
    operationRuns: {
      staleInProgress: {
        runId: "01JTESTRUN0000000000000001",
        operationTitle: "Production Release Checklist",
        completedSteps: 3,
        totalSteps: 6,
        untouchedDays: 2,
      },
    },
    circle: {
      openReviewFriendName: "Elena Vance",
      openReviewCount: 1,
      pendingInviteCount: 1,
      pendingInviteSource: "circle",
    },
    projects: {
      totalActiveCount: 2,
      sharedActive: {
        projectId: "01JTESTPRJ0000000000000001",
        projectName: "Apollo Launch Board",
        openCount: 4,
        hasTeammateActivity: true,
      },
    },
    notes: {
      totalCount: 4,
      sparkNote: {
        noteId: "01JTESTNTE0000000000000001",
        title: "Secret Product Architecture Notes",
      },
    },
    activity14d: {
      habits: 10,
      tasks: 8,
      notes: 4,
      projects: 5,
      operations: 3,
    },
    explicitEveningCheckinTime: null,
    ...overrides,
  };
}

function makeEmptySnapshot(): NudgeWorkspaceSnapshot {
  return {
    habits: {
      totalActiveCount: 0,
      scheduledTodayCount: 0,
      doneTodayCount: 0,
      remainingTodayCount: 0,
      topStreakAtRisk: null,
      topRemainingHabitTitle: null,
    },
    tasks: {
      totalOpenCount: 0,
      dueTodayCount: 0,
      overdueCount: 0,
      completedTodayCount: 0,
      topTaskTitle: null,
    },
    operationRuns: { staleInProgress: null },
    circle: {
      openReviewFriendName: null,
      openReviewCount: 0,
      pendingInviteCount: 0,
      pendingInviteSource: "inbox",
    },
    projects: { totalActiveCount: 0, sharedActive: null },
    notes: { totalCount: 0, sparkNote: null },
    activity14d: {
      habits: 0,
      tasks: 0,
      notes: 0,
      projects: 0,
      operations: 0,
    },
    explicitEveningCheckinTime: null,
  };
}

describe("nudge-engine Stage 1: Eligibility & Non-Overlap", () => {
  // 2026-12-07T18:05:00Z -> UTC hour 18
  const utc18 = Date.parse("2026-12-07T18:05:00.000Z");
  const utc09 = Date.parse("2026-12-07T09:05:00.000Z");

  it("rejects users with 0 active push subscriptions", () => {
    const res = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: false,
      prefs: makePrefs(),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 2,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(res).toMatchObject({
      eligible: false,
      reason: "no_push_subscription",
    });
  });

  it("rejects manually disabled and fatigue auto-paused users", () => {
    const manual = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs({ enabled: false }),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 2,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(manual).toMatchObject({
      eligible: false,
      reason: "manually_disabled",
    });

    const paused = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs({ autoPausedAt: utc18 - DAY_MS }),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 2,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(paused).toMatchObject({
      eligible: false,
      reason: "fatigue_auto_paused",
    });
  });

  it("enforces strict quiet hours (22:00–07:00) and smart adaptive default hour", () => {
    const quietLate = evaluateNudgeEligibility({
      nowMs: Date.parse("2026-12-07T22:00:00.000Z"),
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs({ preferredLocalHour: 21 }),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 1,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(quietLate).toMatchObject({ eligible: false, reason: "quiet_hours" });

    const quietEarly = evaluateNudgeEligibility({
      nowMs: Date.parse("2026-12-07T06:59:00.000Z"),
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs({ preferredLocalHour: 7 }),
      hasActiveHabits: false,
      scheduledHabitsTodayCount: 0,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(quietEarly).toMatchObject({ eligible: false, reason: "quiet_hours" });

    // Smart default = 18 when hasActiveHabits, 9 when no active habits
    expect(
      evaluateNudgeEligibility({
        nowMs: utc09,
        timezone: "UTC",
        hasActivePushSubscription: true,
        prefs: makePrefs(),
        hasActiveHabits: true,
        scheduledHabitsTodayCount: 1,
        explicitEveningCheckinTime: null,
        hasNudgeForToday: false,
        lastActiveAt: null,
      })
    ).toMatchObject({
      eligible: false,
      reason: "hour_mismatch",
      targetLocalHour: 18,
    });

    expect(
      evaluateNudgeEligibility({
        nowMs: utc09,
        timezone: "UTC",
        hasActivePushSubscription: true,
        prefs: makePrefs(),
        hasActiveHabits: false,
        scheduledHabitsTodayCount: 0,
        explicitEveningCheckinTime: null,
        hasNudgeForToday: false,
        lastActiveAt: null,
      })
    ).toMatchObject({ eligible: true, targetLocalHour: 9 });
  });

  it("suppresses users active within 3 hours and allows after 3 hours", () => {
    const active = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs(),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 1,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: utc18 - 2 * HOUR_MS,
    });
    expect(active).toMatchObject({
      eligible: false,
      reason: "recently_active",
    });

    const stale = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs(),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 1,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: utc18 - 3 * HOUR_MS - 1_000,
    });
    expect(stale).toMatchObject({ eligible: true });
  });

  it("enforces strict anti-overlap when eveningCheckinTime is set and scheduled habits exist today", () => {
    const overlap = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs(),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 2,
      explicitEveningCheckinTime: "21:00",
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(overlap).toMatchObject({
      eligible: false,
      reason: "explicit_evening_checkin_overlap",
    });

    // When 0 habits are scheduled today, anti-overlap does not suppress
    const noHabitsToday = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs(),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 0,
      explicitEveningCheckinTime: "21:00",
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(noHabitsToday).toMatchObject({ eligible: true });
  });

  it("allows post-target-hour catch-up delivery through 21:59 after active-user suppression while still blocking before target hour", () => {
    // User with active habits (targetLocalHour = 18) was active at 16:30 -> suppressed at 18:00 & 19:00,
    // then becomes eligible at 20:00 instead of being permanently starved for the day.
    const activeAt1630 = Date.parse("2026-12-07T16:30:00.000Z");
    const utc17 = Date.parse("2026-12-07T17:00:00.000Z");
    const utc20 = Date.parse("2026-12-07T20:00:00.000Z");

    expect(
      evaluateNudgeEligibility({
        nowMs: utc17,
        timezone: "UTC",
        hasActivePushSubscription: true,
        prefs: makePrefs(),
        hasActiveHabits: true,
        scheduledHabitsTodayCount: 1,
        explicitEveningCheckinTime: null,
        hasNudgeForToday: false,
        lastActiveAt: null,
      })
    ).toMatchObject({ eligible: false, reason: "hour_mismatch" });

    expect(
      evaluateNudgeEligibility({
        nowMs: utc20,
        timezone: "UTC",
        hasActivePushSubscription: true,
        prefs: makePrefs(),
        hasActiveHabits: true,
        scheduledHabitsTodayCount: 1,
        explicitEveningCheckinTime: null,
        hasNudgeForToday: false,
        lastActiveAt: activeAt1630,
      })
    ).toMatchObject({ eligible: true, localHour: 20, targetLocalHour: 18 });
  });

  it("snaps early cloud cron jitter to the exact interval boundary without shifting normal ticks", () => {
    const earlyHour = Date.parse("2026-12-07T17:59:59.500Z");
    expect(normalizeCronTickMs(earlyHour, 60)).toBe(
      Date.parse("2026-12-07T18:00:00.000Z")
    );

    const early15m = Date.parse("2026-12-07T18:14:57.000Z");
    expect(normalizeCronTickMs(early15m, 15)).toBe(
      Date.parse("2026-12-07T18:15:00.000Z")
    );

    const normalTick = Date.parse("2026-12-07T18:02:10.000Z");
    expect(normalizeCronTickMs(normalTick, 60)).toBe(normalTick);
  });

  it("suppresses when fatigue backoff window is still active", () => {
    const res = evaluateNudgeEligibility({
      nowMs: utc18,
      timezone: "UTC",
      hasActivePushSubscription: true,
      prefs: makePrefs({ ignoredStreak: 4, nextEligibleAt: utc18 + HOUR_MS }),
      hasActiveHabits: true,
      scheduledHabitsTodayCount: 1,
      explicitEveningCheckinTime: null,
      hasNudgeForToday: false,
      lastActiveAt: null,
    });
    expect(res).toMatchObject({
      eligible: false,
      reason: "fatigue_backoff_active",
    });
  });
});

describe("nudge-engine Stages 2–4: Scoring, Variety, Cold Start, Privacy & Copy Limits", () => {
  const localDateKey = "2026-12-07";

  it("provides 48+ distinct templates covering all 10 categories in both tones plus privacy mode", () => {
    expect(NUDGE_TEMPLATE_CATALOG.length).toBeGreaterThanOrEqual(60);
    const keys = new Set(NUDGE_TEMPLATE_CATALOG.map((t) => t.key));
    expect(keys.size).toBe(NUDGE_TEMPLATE_CATALOG.length);

    for (const category of SYSTEM_NUDGE_CATEGORIES) {
      const stdBalanced = NUDGE_TEMPLATE_CATALOG.filter(
        (t) => t.category === category && t.tone === "balanced" && !t.privacySafe
      );
      const stdMinimal = NUDGE_TEMPLATE_CATALOG.filter(
        (t) => t.category === category && t.tone === "minimal" && !t.privacySafe
      );
      const privBalanced = NUDGE_TEMPLATE_CATALOG.filter(
        (t) => t.category === category && t.tone === "balanced" && t.privacySafe
      );
      const privMinimal = NUDGE_TEMPLATE_CATALOG.filter(
        (t) => t.category === category && t.tone === "minimal" && t.privacySafe
      );
      expect(stdBalanced.length).toBeGreaterThanOrEqual(3);
      expect(stdMinimal.length).toBeGreaterThanOrEqual(3);
      expect(privBalanced.length).toBeGreaterThanOrEqual(1);
      expect(privMinimal.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("rotates categories across consecutive days via recentCategoryPenalty", () => {
    const snapshot = makeSnapshot();
    const day1 = selectAndRenderBestNudge({
      snapshot,
      history: [],
      localDateKey: "2026-12-07",
      tone: "balanced",
      privacyMode: false,
    });
    expect(day1).not.toBeNull();
    expect(day1!.rendered.category).toBe("habit_streak_save");

    const historyAfterDay1: NudgeHistoryEntry[] = [
      {
        localDateKey: "2026-12-07",
        category: day1!.rendered.category,
        templateKey: day1!.rendered.templateKey,
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-12-07T18:00:00Z"),
        clickedAt: null,
      },
    ];

    const day2 = selectAndRenderBestNudge({
      snapshot,
      history: historyAfterDay1,
      localDateKey: "2026-12-08",
      tone: "balanced",
      privacyMode: false,
    });
    expect(day2).not.toBeNull();
    expect(day2!.rendered.category).not.toBe(day1!.rendered.category);
  });

  it("boosts categories with higher click-through affinity over ignored categories", () => {
    const snapshot = makeSnapshot({
      habits: {
        totalActiveCount: 0,
        scheduledTodayCount: 0,
        doneTodayCount: 0,
        remainingTodayCount: 0,
        topStreakAtRisk: null,
        topRemainingHabitTitle: null,
      },
    });
    const candidates = generateNudgeCandidates(snapshot, [], localDateKey);

    const historyWithProjectClicks: NudgeHistoryEntry[] = [
      {
        localDateKey: "2026-12-01",
        category: "project_collab",
        templateKey: "project_collab_bal_1",
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-12-01T09:00:00Z"),
        clickedAt: Date.parse("2026-12-01T09:05:00Z"),
      },
      {
        localDateKey: "2026-12-02",
        category: "project_collab",
        templateKey: "project_collab_bal_2",
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-12-02T09:00:00Z"),
        clickedAt: Date.parse("2026-12-02T09:04:00Z"),
      },
      {
        localDateKey: "2026-11-28",
        category: "task_focus",
        templateKey: "task_focus_bal_1",
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-11-28T09:00:00Z"),
        clickedAt: null,
      },
      {
        localDateKey: "2026-11-29",
        category: "task_focus",
        templateKey: "task_focus_bal_2",
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-11-29T09:00:00Z"),
        clickedAt: null,
      },
      {
        localDateKey: "2026-11-30",
        category: "task_focus",
        templateKey: "task_focus_bal_3",
        deliveryStatus: "delivered",
        sentAt: Date.parse("2026-11-30T09:00:00Z"),
        clickedAt: null,
      },
    ];

    const scored = scoreCandidates(
      candidates,
      snapshot,
      historyWithProjectClicks,
      localDateKey
    );
    const projectScore = scored.find((c) => c.category === "project_collab")!;
    const taskScore = scored.find((c) => c.category === "task_focus")!;
    expect(projectScore.affinityMultiplier).toBeGreaterThan(
      taskScore.affinityMultiplier
    );
    expect(projectScore.score).toBeGreaterThan(taskScore.score);
  });

  it("never repeats a templateKey sent within 14 days while unused variants remain", () => {
    const snapshot = makeSnapshot();
    const candidate = generateNudgeCandidates(snapshot, [], localDateKey).find(
      (c) => c.category === "habit_streak_save"
    )!;

    const usedKeys: string[] = [];
    const history: NudgeHistoryEntry[] = [];

    for (let day = 1; day <= 3; day++) {
      const rendered = renderNudgeMessage(candidate, {
        tone: "balanced",
        privacyMode: false,
        history,
        localDateKey: `2026-12-0${day}`,
      });
      expect(usedKeys).not.toContain(rendered.templateKey);
      usedKeys.push(rendered.templateKey);
      history.push({
        localDateKey: `2026-12-0${day}`,
        category: "habit_streak_save",
        templateKey: rendered.templateKey,
        deliveryStatus: "delivered",
        sentAt: Date.parse(`2026-12-0${day}T18:00:00Z`),
        clickedAt: null,
      });
    }
    expect(new Set(usedKeys).size).toBe(3);
  });

  it("rotates empty-workspace cold_start nudges across Habits, Today (Tasks/Notes), and Projects", () => {
    const empty = makeEmptySnapshot();
    const history: NudgeHistoryEntry[] = [];
    const links: string[] = [];

    for (let i = 1; i <= 3; i++) {
      const pick = selectAndRenderBestNudge({
        snapshot: empty,
        history,
        localDateKey: `2026-12-0${i}`,
        tone: "balanced",
        privacyMode: false,
      });
      expect(pick).not.toBeNull();
      expect(pick!.rendered.category).toBe("cold_start");
      links.push(pick!.rendered.deepLink);
      history.push({
        localDateKey: `2026-12-0${i}`,
        category: "cold_start",
        templateKey: pick!.rendered.templateKey,
        deliveryStatus: "delivered",
        sentAt: Date.parse(`2026-12-0${i}T09:00:00Z`),
        clickedAt: null,
      });
    }

    expect(links).toEqual(["/app/habits", "/app/today", "/app/projects"]);
  });

  it("suppresses all_done_celebration when already sent within the last 7 days", () => {
    const finishedSnapshot = makeSnapshot({
      habits: {
        totalActiveCount: 2,
        scheduledTodayCount: 2,
        doneTodayCount: 2,
        remainingTodayCount: 0,
        topStreakAtRisk: null,
        topRemainingHabitTitle: null,
      },
      tasks: {
        totalOpenCount: 0,
        dueTodayCount: 0,
        overdueCount: 0,
        completedTodayCount: 3,
        topTaskTitle: null,
      },
    });

    const first = selectAndRenderBestNudge({
      snapshot: finishedSnapshot,
      history: [],
      localDateKey: "2026-12-07",
      tone: "balanced",
      privacyMode: false,
    });
    expect(first?.rendered.category).toBe("all_done_celebration");

    const suppressed = selectAndRenderBestNudge({
      snapshot: finishedSnapshot,
      history: [
        {
          localDateKey: "2026-12-04",
          category: "all_done_celebration",
          templateKey: "all_done_celebration_bal_1",
          deliveryStatus: "delivered",
          sentAt: Date.parse("2026-12-04T18:00:00Z"),
          clickedAt: null,
        },
      ],
      localDateKey: "2026-12-07",
      tone: "balanced",
      privacyMode: false,
    });
    expect(suppressed).toBeNull();
  });

  it("guarantees privacyMode = true leaks ZERO sensitive entity titles or friend names and enforces length bounds", () => {
    const secrets = [
      "Morning Meditation",
      "Submit Q4 Tax Filing",
      "Production Release Checklist",
      "Elena Vance",
      "Apollo Launch Board",
      "Secret Product Architecture Notes",
    ];

    const richContext = {
      habitTitle: secrets[0],
      streakDays: 12,
      doneCount: 2,
      remainingCount: 1,
      topHabit: secrets[0],
      dueCount: 2,
      overdueCount: 1,
      topTaskTitle: secrets[1],
      operationTitle: secrets[2],
      completedSteps: 3,
      totalSteps: 6,
      friendName: secrets[3],
      pendingCount: 2,
      projectName: secrets[4],
      openCount: 4,
      noteTitle: secrets[5],
      suggestedModule: "habits" as const,
    };

    for (const category of SYSTEM_NUDGE_CATEGORIES) {
      for (const tone of ["balanced", "minimal"] as const) {
        const renderedPrivate = renderNudgeMessage(
          {
            category,
            deepLink: "/app/today",
            baseUrgency: 70,
            momentumBonus: 0,
            context: richContext,
          },
          {
            tone,
            privacyMode: true,
            history: [],
            localDateKey,
          }
        );

        expect(renderedPrivate.title.length).toBeLessThanOrEqual(
          NUDGE_TITLE_MAX_LEN
        );
        expect(renderedPrivate.body.length).toBeLessThanOrEqual(
          NUDGE_BODY_MAX_LEN
        );

        const combined = `${renderedPrivate.title} ${renderedPrivate.body}`;
        for (const sensitive of secrets) {
          expect(combined).not.toContain(sensitive);
        }

        // Standard mode also respects copy length limits even with very long titles
        const renderedStandard = renderNudgeMessage(
          {
            category,
            deepLink: "/app/today",
            baseUrgency: 70,
            momentumBonus: 0,
            context: {
              ...richContext,
              habitTitle: "A".repeat(80),
              topTaskTitle: "B".repeat(80),
              operationTitle: "C".repeat(80),
              projectName: "D".repeat(80),
              noteTitle: "E".repeat(80),
              friendName: "F".repeat(80),
            },
          },
          {
            tone,
            privacyMode: false,
            history: [],
            localDateKey,
          }
        );
        expect(renderedStandard.title.length).toBeLessThanOrEqual(
          NUDGE_TITLE_MAX_LEN
        );
        expect(renderedStandard.body.length).toBeLessThanOrEqual(
          NUDGE_BODY_MAX_LEN
        );
      }
    }
  });
});

describe("nudge-engine Stage 5: Fatigue Backoff State Machine", () => {
  const baseNow = Date.parse("2026-12-07T18:00:00.000Z");

  it("transitions strictly: 1-2 daily (+20h), 3-5 every 3d, 6-8 weekly, 9 autoPausedAt", () => {
    expect(computeNextBackoffState(0, baseNow)).toEqual({
      ignoredStreak: 1,
      nextEligibleAt: baseNow + 20 * HOUR_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(1, baseNow)).toEqual({
      ignoredStreak: 2,
      nextEligibleAt: baseNow + 20 * HOUR_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(2, baseNow)).toEqual({
      ignoredStreak: 3,
      nextEligibleAt: baseNow + 3 * DAY_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(4, baseNow)).toEqual({
      ignoredStreak: 5,
      nextEligibleAt: baseNow + 3 * DAY_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(5, baseNow)).toEqual({
      ignoredStreak: 6,
      nextEligibleAt: baseNow + 7 * DAY_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(7, baseNow)).toEqual({
      ignoredStreak: 8,
      nextEligibleAt: baseNow + 7 * DAY_MS,
      autoPausedAt: null,
    });
    expect(computeNextBackoffState(8, baseNow)).toEqual({
      ignoredStreak: 9,
      nextEligibleAt: null,
      autoPausedAt: baseNow,
    });
  });
});
