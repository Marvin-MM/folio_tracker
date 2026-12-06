import type { PageContext } from "@repo/contracts";
import type { PageLiveMetadata } from "./page-context-provider";

export interface PageSuggestionChip {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

export interface PageEmptyMonthCard {
  readonly kind: "empty_habits_month";
  readonly yearMonth: string;
  readonly previousMonthLabel: string | null;
  readonly previousMonthYearMonth: string | null;
  readonly previousMonthHabitCount: number;
  readonly customizePrompt: string;
}

export interface PageAwareSuggestions {
  readonly headline: string;
  readonly subtitle: string;
  readonly featuredCard: PageEmptyMonthCard | null;
  readonly chips: readonly PageSuggestionChip[];
}

/**
 * Pure zero-token page-aware idle suggestions shown inside the Assistant Drawer
 * before the user sends a message. Zero LLM calls are made to render this state.
 */
export function getPageAwareSuggestions(
  pageContext: PageContext,
  metadata: PageLiveMetadata
): PageAwareSuggestions {
  if (pageContext.viewKind === "habits") {
    const yearMonth = metadata.yearMonth ?? new Date().toISOString().slice(0, 7);
    if (metadata.habitsMonthEmpty) {
      const prevLabel = metadata.previousMonthLabel ?? "last month";
      const prevYm = metadata.previousMonthYearMonth;
      return {
        headline: `Set up ${yearMonth} habits`,
        subtitle:
          "Carry over last month's roster directly or ask for a tailored keep / add / archive diff.",
        featuredCard: {
          kind: "empty_habits_month",
          yearMonth,
          previousMonthLabel: metadata.previousMonthLabel ?? null,
          previousMonthYearMonth: prevYm ?? null,
          previousMonthHabitCount: metadata.previousMonthHabitCount ?? 0,
          customizePrompt: prevYm
            ? `Help me roll over my habits from ${prevYm} (${prevLabel}) into ${yearMonth}. Show me a keep/add/archive diff first.`
            : `Help me set up a starter habit roster for ${yearMonth}.`,
        },
        chips: [
          {
            id: "habits-new-month-customize",
            label: "Customize rollover diff",
            prompt: `Look at my previous month's habits and propose a customized rollover into ${yearMonth}.`,
          },
          {
            id: "habits-new-month-check",
            label: "Review last month's completion",
            prompt: "Summarize my habit completion rates from last month.",
          },
        ],
      };
    }

    return {
      headline: "Habits Assistant",
      subtitle:
        "Describe your day naturally to log habits with micro-notes, or switch views live.",
      featuredCard: null,
      chips: [
        {
          id: "habits-natural-checkin",
          label: "Natural habit check-in",
          prompt:
            "Check my habits for today and help me mark what I completed or missed.",
        },
        {
          id: "habits-chart-trends",
          label: "Chart my habit progress",
          prompt:
            "Show me a visual chart of my habit check-ins and daily habit completions over the last 14 days.",
        },
        {
          id: "habits-switch-mode",
          label: "Switch to Full Month mode",
          prompt:
            "Switch the Scoring Mode control on this page to Full Month using ui_act.",
        },
      ],
    };
  }

  if (pageContext.viewKind === "today") {
    const overdue = metadata.overdueTasksCount ?? 0;
    const unlogged = metadata.unloggedHabitsTodayCount ?? 0;
    const chips: PageSuggestionChip[] = [];

    if (overdue > 0) {
      chips.push({
        id: "today-overdue",
        label: `Triage ${overdue} overdue ${overdue === 1 ? "task" : "tasks"}`,
        prompt: `Review my ${overdue} overdue tasks and propose realistic reschedules or priorities.`,
      });
    }
    if (unlogged > 0) {
      chips.push({
        id: "today-unlogged-habits",
        label: `Check in on ${unlogged} unlogged ${unlogged === 1 ? "habit" : "habits"}`,
        prompt:
          "Show me my unlogged habits for today so I can tell you which ones I did.",
      });
    }
    chips.push({
      id: "today-plan",
      label: "Plan the rest of today",
      prompt:
        "Look at my Today tasks and habits and suggest a calm, focused order for the rest of today.",
    });

    return {
      headline: "Today Focus",
      subtitle:
        overdue > 0 || unlogged > 0
          ? `${overdue} overdue · ${unlogged} unlogged habits today`
          : "All clear — capture tasks, reminders, or check in on habits.",
      featuredCard: null,
      chips,
    };
  }

  if (pageContext.viewKind === "operation_edit") {
    return {
      headline: "Operation Builder Co-Pilot",
      subtitle:
        "Stage live title, summary, or step improvements right in the form — review or revert before saving.",
      featuredCard: null,
      chips: [
        {
          id: "op-edit-stage-verify",
          label: "Stage Verification Improvements",
          prompt:
            "Inspect the Operation Builder fields currently on screen via ui_snapshot and stage clearer title/summary or step title improvements without pressing Save.",
        },
        {
          id: "op-edit-draft-new",
          label: "Turn Notes into Steps",
          prompt:
            "Help me turn rough prose or workspace notes into a clean private Operation draft with timers and verification cues.",
        },
      ],
    };
  }

  if (
    pageContext.viewKind === "operations" ||
    pageContext.viewKind === "operation_detail"
  ) {
    return {
      headline: "Operations Architect",
      subtitle:
        "Research a topic or convert rough notes into a private, versioned Operation blueprint.",
      featuredCard: null,
      chips: [
        {
          id: "ops-research-draft",
          label: "Research & Draft Operation",
          prompt:
            "Research best practices and draft a private Operation blueprint with variables, timers, and verification cues.",
        },
        {
          id: "ops-prose-to-flow",
          label: "Turn Notes into Steps",
          prompt:
            "Turn my process description into a structured private Operation blueprint (any domain: cooking, fitness, DIY, tech, study, or business).",
        },
        {
          id: "ops-filter-cooking",
          label: "Filter Cooking blueprints",
          prompt:
            "Switch the Operation Domain filter on this page to Cooking using ui_act.",
        },
      ],
    };
  }

  return {
    headline: "Panda",
    subtitle:
      "Inspect your workspace, capture tasks & notes, log habits semantically, or draft Operations.",
    featuredCard: null,
    chips: [
      {
        id: "default-snapshot",
        label: "Chart my workspace progress",
        prompt: "Give me a visual breakdown and charts of my tasks, projects, and habit check-ins.",
      },
      {
        id: "default-capture",
        label: "Capture tasks & reminders",
        prompt:
          "Help me capture a few tasks with realistic due dates and reminders.",
      },
      {
        id: "default-search",
        label: "Draft a private Operation",
        prompt: "Help me turn a process into a structured private Operation draft.",
      },
    ],
  };
}
