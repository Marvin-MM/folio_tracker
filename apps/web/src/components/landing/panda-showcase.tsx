"use client";

import dynamic from "next/dynamic";
import { useState, type CSSProperties } from "react";
import {
  ArrowUpRight,
  BarChart3,
  Bell,
  BookOpen,
  CalendarCheck2,
  Check,
  CheckSquare2,
  Database,
  FileText,
  Lock,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { PandaIcon } from "@/components/agent/panda-icon";
import s from "./landing.module.css";

const Panda3DMascot = dynamic(
  () =>
    import("@/components/agent/panda-3d-mascot").then((m) => m.Panda3DMascot),
  {
    ssr: false,
    loading: () => (
      <div className={s.pandaFallbackStage} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/panda.png"
          alt=""
          width={116}
          height={116}
          className={s.pandaFallbackImg}
        />
      </div>
    ),
  },
);

type ScenarioId = "habits" | "analytics" | "blueprint" | "plan";
type AgentMode = "auto" | "review";
type HabitStatus = "done" | "missed" | "skipped";

interface ScenarioMeta {
  id: ScenarioId;
  label: string;
  shortHint: string;
  prompt: string;
  trace: string;
  icon: typeof CalendarCheck2;
}

const SCENARIOS: readonly ScenarioMeta[] = [
  {
    id: "habits",
    label: "Habit check-ins",
    shortHint: "Natural language -> live matrix",
    prompt: 'Mark "Wake up by 5am" as done and "Evening walk" as missed for today',
    trace: "Loaded 3 habits · 2026-12-06",
    icon: CalendarCheck2,
  },
  {
    id: "analytics",
    label: "Visual analytics",
    shortHint: "Verified charts & KPI cards",
    prompt: "Chart my open tasks by priority and 14-day habit check-in rate",
    trace: "Verified workspace reads · Last 14 days",
    icon: BarChart3,
  },
  {
    id: "blueprint",
    label: "Private blueprint",
    shortHint: "Prose -> scanned private draft",
    prompt:
      "Draft an Operation for my morning launch checklist with 3 timed steps",
    trace: "Secret Scanner passed · 0 advisories",
    icon: BookOpen,
  },
  {
    id: "plan",
    label: "Workspace plan",
    shortHint: "Task + note + reminder in 1 tx",
    prompt:
      'Add "Ship release notes" due tomorrow with a linked note and 9am reminder',
    trace: "Single ACID transaction · 3 linked items",
    icon: CheckSquare2,
  },
] as const;

const PRIORITY_BARS = [
  { label: "High", value: 2, tone: "warm" as const },
  { label: "Medium", value: 2, tone: "warm" as const },
  { label: "Low", value: 1, tone: "slate" as const },
  { label: "None", value: 1, tone: "muted" as const },
] as const;

const HABIT_DONUT = [
  { label: "Done", count: 12, color: "var(--accent-done)" },
  { label: "Missed", count: 2, color: "var(--accent-collab)" },
  { label: "Skipped", count: 1, color: "var(--accent-primary)" },
] as const;

const PIPELINE_STEPS = [
  {
    step: "01",
    title: "Reads live context",
    body: "Grounds answers, schedules, and charts in your real tasks, notes, projects, and habits.",
    icon: Database,
  },
  {
    step: "02",
    title: "Honors your mode",
    body: "Pauses with editable approval cards in Review Mode, or runs clear requests in Auto Mode.",
    icon: SlidersHorizontal,
  },
  {
    step: "03",
    title: "Commits safely",
    body: "Multi-item plans commit in one ACID transaction. Blueprints pass the Secret Scanner as Private Drafts.",
    icon: ShieldCheck,
  },
  {
    step: "04",
    title: "Always reversible",
    body: "Every applied mutation returns a calm receipt with conflict-checked 24-hour 1-click Undo.",
    icon: RotateCcw,
  },
] as const;

export function PandaShowcase() {
  const [scenario, setScenario] = useState<ScenarioId>("habits");
  const [mode, setMode] = useState<AgentMode>("auto");

  // Interactive demo state for Habit Check-In
  const [habitStatuses, setHabitStatuses] = useState<
    [HabitStatus, HabitStatus]
  >(["done", "missed"]);
  const [habitApplied, setHabitApplied] = useState<boolean>(true);

  // Interactive demo state for Analytics bar focus
  const [focusedBar, setFocusedBar] = useState<number>(0);

  // Interactive demo state for Operation Draft
  const [draftSaved, setDraftSaved] = useState<boolean>(true);

  // Interactive demo state for Workspace Plan
  const [planChecked, setPlanChecked] = useState<[boolean, boolean, boolean]>([
    true,
    true,
    true,
  ]);
  const [planApplied, setPlanApplied] = useState<boolean>(true);

  const activeMeta =
    SCENARIOS.find((item) => item.id === scenario) ?? SCENARIOS[0]!;

  const handleModeChange = (nextMode: AgentMode) => {
    setMode(nextMode);
    const shouldApply = nextMode === "auto";
    setHabitApplied(shouldApply);
    setDraftSaved(shouldApply);
    setPlanApplied(shouldApply);
  };

  const handleScenarioChange = (nextScenario: ScenarioId) => {
    setScenario(nextScenario);
    const shouldApply = mode === "auto";
    setHabitApplied(shouldApply);
    setDraftSaved(shouldApply);
    setPlanApplied(shouldApply);
  };

  const statusPillText = (() => {
    if (scenario === "analytics") return "Grounded visual report";
    if (scenario === "habits") {
      return habitApplied
        ? mode === "auto"
          ? "Auto-applied · Undo ready"
          : "Approved · Undo ready"
        : mode === "auto"
          ? "Reverted cleanly"
          : "Awaiting your approval";
    }
    if (scenario === "blueprint") {
      return draftSaved
        ? "Saved as Private Draft"
        : mode === "auto"
          ? "Draft deleted cleanly"
          : "Ready to save draft";
    }
    return planApplied
      ? mode === "auto"
        ? "Committed in 1 transaction"
        : "Approved · Undo ready"
      : mode === "auto"
        ? "All 3 changes undone"
        : "Select actions to approve";
  })();

  const selectedPlanCount = planChecked.filter(Boolean).length;

  // Donut SVG ring math (r=38 -> circumference = 2 * pi * 38 ≈ 238.76)
  const donutTotal = HABIT_DONUT.reduce((sum, item) => sum + item.count, 0);
  const donutCircumference = 2 * Math.PI * 38;
  const donutSegments = HABIT_DONUT.reduce<
    Array<{
      label: string;
      count: number;
      color: string;
      dash: number;
      offset: number;
    }>
  >((acc, seg) => {
    const prevDashSum = acc.reduce((s0, item) => s0 + item.dash, 0);
    const dash = (seg.count / donutTotal) * donutCircumference;
    acc.push({ ...seg, dash, offset: -prevDashSum });
    return acc;
  }, []);

  return (
    <div className={s.pandaWrap}>
      <div
        className={s.pandaStudio}
        data-reveal=""
        aria-label="Interactive Panda assistant showcase"
      >
        {/* Left Stage: 3D Panda + Mode Switch + Scenario Picker */}
        <div className={s.pandaLeft}>
          <div className={s.pandaStage}>
            <div className={s.pandaMascotWrap}>
              <Panda3DMascot size={144} />
            </div>
            <div className={s.pandaStageMeta}>
              <span className={s.pandaLivePill}>
                <span className={s.liveDot} aria-hidden="true" />
                {statusPillText}
              </span>
              <p className={s.pandaStageHint}>
                Move your pointer near Panda, then toggle modes or test a live
                scenario.
              </p>
            </div>
          </div>

          <div className={s.pandaControlBlock}>
            <span className={s.pandaEyebrow}>Execution mode</span>
            <div
              className={s.pandaModeSwitch}
              role="group"
              aria-label="Panda execution mode"
            >
              <button
                type="button"
                aria-pressed={mode === "review"}
                onClick={() => handleModeChange("review")}
                className={s.pandaModeBtn}
              >
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Review Mode</span>
              </button>
              <button
                type="button"
                aria-pressed={mode === "auto"}
                onClick={() => handleModeChange("auto")}
                className={s.pandaModeBtn}
              >
                <Zap size={14} aria-hidden="true" />
                <span>Auto Mode</span>
              </button>
            </div>
            <p className={s.pandaModeCaption}>
              {mode === "auto"
                ? "Executes clear requests straight away with 24h Undo. Blueprints stay Private Drafts."
                : "Prepares editable approval cards so you choose exactly what lands in your workspace."}
            </p>
          </div>

          <div className={s.pandaControlBlock}>
            <span className={s.pandaEyebrow}>Try a workflow</span>
            <div
              className={s.pandaScenarioList}
              role="tablist"
              aria-label="Panda capabilities"
            >
              {SCENARIOS.map((item) => {
                const Icon = item.icon;
                const active = item.id === scenario;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleScenarioChange(item.id)}
                    className={s.pandaScenarioBtn}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>
                      <strong>{item.label}</strong>
                      <small>{item.shortHint}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Stage: Live Simulated Panda Drawer */}
        <div
          className={s.pandaDrawer}
          role="tabpanel"
          aria-label={`Panda demo: ${activeMeta.label}`}
        >
          <div className={s.pandaDrawerHead}>
            <div className={s.pandaDrawerBrand}>
              <PandaIcon size={20} />
              <strong>Panda</strong>
              <span
                className={
                  mode === "auto" ? s.pandaBadgeAuto : s.pandaBadgeReview
                }
              >
                {mode === "auto" ? (
                  <>
                    <Zap size={11} aria-hidden="true" /> Auto
                  </>
                ) : (
                  "Review"
                )}
              </span>
            </div>
            <kbd className={s.pandaShortcut}>⌘J</kbd>
          </div>

          <div className={s.pandaTranscript}>
            <div className={s.pandaUserBubble}>{activeMeta.prompt}</div>

            <div className={s.pandaTrace}>
              <Sparkles size={12} aria-hidden="true" />
              <span>{activeMeta.trace}</span>
            </div>

            {/* SCENARIO 1: HABIT CHECK-INS */}
            {scenario === "habits" && (
              <div className={s.pandaCardStack}>
                {habitApplied ? (
                  <div className={s.pandaReceipt}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <CalendarCheck2 size={13} aria-hidden="true" />
                        HABITS LOGGED
                      </span>
                      <div className={s.pandaCardBadges}>
                        <span className={s.pandaMonoTag}>2026-12-06</span>
                        <span className={s.pandaAppliedTag}>
                          <Check size={11} aria-hidden="true" />
                          {mode === "auto" ? "Auto-applied" : "Approved"}
                        </span>
                      </div>
                    </div>

                    <ul className={s.pandaReceiptRows}>
                      {(
                        [
                          { title: "Wake up by 5am", status: habitStatuses[0] },
                          { title: "Evening walk", status: habitStatuses[1] },
                        ] as const
                      ).map((row) => (
                        <li key={row.title}>
                          <span>{row.title}</span>
                          <span
                            className={
                              row.status === "done"
                                ? s.pandaPillDone
                                : row.status === "missed"
                                  ? s.pandaPillMissed
                                  : s.pandaPillSkipped
                            }
                          >
                            {row.status === "done" ? (
                              <>
                                <Check size={11} aria-hidden="true" /> Done
                              </>
                            ) : row.status === "missed" ? (
                              <>
                                <X size={11} aria-hidden="true" /> Missed
                              </>
                            ) : (
                              "Skipped"
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className={s.pandaCardFooter}>
                      <span>
                        Read-only receipt · 24h Undo · no unsolicited reminders
                      </span>
                      <button
                        type="button"
                        className={s.pandaGhostBtn}
                        onClick={() => setHabitApplied(false)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Undo
                      </button>
                    </div>
                  </div>
                ) : mode === "auto" ? (
                  <div className={s.pandaUndoneCard}>
                    <div>
                      <strong>Habit check-in undone</strong>
                      <p>
                        Both habits were reverted to unlogged for 2026-12-06.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={s.pandaPrimaryBtn}
                      onClick={() => setHabitApplied(true)}
                    >
                      Run again
                    </button>
                  </div>
                ) : (
                  <div className={s.pandaProposal}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <CalendarCheck2 size={13} aria-hidden="true" />
                        HABIT CHECK-IN · REVIEW
                      </span>
                      <span className={s.pandaMonoTag}>2026-12-06</span>
                    </div>

                    <div className={s.pandaPickerList}>
                      {(["Wake up by 5am", "Evening walk"] as const).map(
                        (title, idx) => (
                          <div key={title} className={s.pandaPickerItem}>
                            <strong>{title}</strong>
                            <div
                              className={s.pandaStatusRadios}
                              role="group"
                              aria-label={`Status for ${title}`}
                            >
                              {(["done", "missed", "skipped"] as const).map(
                                (status) => (
                                  <button
                                    key={status}
                                    type="button"
                                    aria-pressed={habitStatuses[idx] === status}
                                    onClick={() =>
                                      setHabitStatuses((prev) =>
                                        idx === 0
                                          ? [status, prev[1]]
                                          : [prev[0], status],
                                      )
                                    }
                                    data-tone={status}
                                  >
                                    {status === "done"
                                      ? "Done"
                                      : status === "missed"
                                        ? "Missed"
                                        : "Skipped"}
                                  </button>
                                ),
                              )}
                            </div>
                          </div>
                        ),
                      )}
                    </div>

                    <div className={s.pandaCardFooter}>
                      <span>Done, Missed, or Skipped only</span>
                      <button
                        type="button"
                        className={s.pandaPrimaryBtn}
                        onClick={() => setHabitApplied(true)}
                      >
                        Approve selected (2)
                      </button>
                    </div>
                  </div>
                )}

                {/* Live synchronized mini Today strip */}
                <div className={s.pandaLiveSync}>
                  <span className={s.pandaSyncLabel}>Today’s Habits sync</span>
                  <div className={s.pandaSyncPills}>
                    <span
                      data-state={habitApplied ? habitStatuses[0] : "pending"}
                    >
                      Wake up by 5am
                    </span>
                    <span data-state="pending">Learn a new word</span>
                    <span
                      data-state={habitApplied ? habitStatuses[1] : "pending"}
                    >
                      Evening walk
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* SCENARIO 2: VISUAL ANALYTICS */}
            {scenario === "analytics" && (
              <div className={s.pandaReportCard}>
                <div className={s.pandaCardTop}>
                  <span className={s.pandaCardKicker}>
                    <BarChart3 size={13} aria-hidden="true" />
                    WORKSPACE DASHBOARD
                  </span>
                  <span className={s.pandaMonoTag}>Last 14 Days</span>
                </div>

                <div className={s.pandaKpiGrid}>
                  <div>
                    <small>Habit rate</small>
                    <strong className={s.kpiDone}>80%</strong>
                  </div>
                  <div>
                    <small>Open tasks</small>
                    <strong>6</strong>
                  </div>
                  <div>
                    <small>Active projects</small>
                    <strong className={s.kpiSlate}>2</strong>
                  </div>
                </div>

                <div className={s.pandaChartSplit}>
                  {/* Interactive Priority Bar Chart */}
                  <div className={s.pandaSubChart}>
                    <div className={s.pandaSubChartHead}>
                      <strong>Tasks by Priority</strong>
                      <span className={s.pandaChartReadout}>
                        {PRIORITY_BARS[focusedBar]?.label}:{" "}
                        {PRIORITY_BARS[focusedBar]?.value}
                      </span>
                    </div>
                    <div
                      className={s.pandaBars}
                      role="group"
                      aria-label="Tasks by priority chart"
                    >
                      {PRIORITY_BARS.map((bar, idx) => (
                        <button
                          key={bar.label}
                          type="button"
                          className={s.pandaBarBtn}
                          aria-pressed={focusedBar === idx}
                          onMouseEnter={() => setFocusedBar(idx)}
                          onFocus={() => setFocusedBar(idx)}
                          onClick={() => setFocusedBar(idx)}
                        >
                          <span className={s.pandaBarTrack}>
                            <i
                              data-tone={bar.tone}
                              style={
                                {
                                  height: `${Math.round((bar.value / 2.4) * 100)}%`,
                                } as CSSProperties
                              }
                            />
                          </span>
                          <small>{bar.label}</small>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Pure-SVG Habit Donut */}
                  <div className={s.pandaSubChart}>
                    <div className={s.pandaSubChartHead}>
                      <strong>Habit Check-ins</strong>
                      <span className={s.pandaChartReadout}>15 total</span>
                    </div>
                    <div className={s.pandaDonutRow}>
                      <svg
                        viewBox="0 0 100 100"
                        width="88"
                        height="88"
                        className={s.pandaDonutSvg}
                        role="img"
                        aria-label="15 habit check-ins: 12 done, 2 missed, 1 skipped"
                      >
                        {donutSegments.map((seg) => (
                          <circle
                            key={seg.label}
                            cx="50"
                            cy="50"
                            r="38"
                            fill="none"
                            stroke={seg.color}
                            strokeWidth="12"
                            strokeDasharray={`${Math.max(0, seg.dash - 2.5)} ${donutCircumference}`}
                            strokeDashoffset={seg.offset}
                            transform="rotate(-90 50 50)"
                          />
                        ))}
                        <text
                          x="50"
                          y="54"
                          textAnchor="middle"
                          className={s.pandaDonutCenter}
                        >
                          15
                        </text>
                      </svg>
                      <dl className={s.pandaDonutLegend}>
                        {HABIT_DONUT.map((seg) => (
                          <div key={seg.label}>
                            <dt>
                              <i style={{ background: seg.color }} />
                              {seg.label}
                            </dt>
                            <dd>{seg.count}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SCENARIO 3: PRIVATE BLUEPRINT DRAFT */}
            {scenario === "blueprint" && (
              <div className={s.pandaCardStack}>
                {draftSaved ? (
                  <div className={s.pandaReceipt}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <BookOpen size={13} aria-hidden="true" />
                        OPERATION DRAFT
                      </span>
                      <div className={s.pandaCardBadges}>
                        <span className={s.pandaDraftTag}>
                          <Lock size={10} aria-hidden="true" /> Private Draft
                        </span>
                        <span className={s.pandaAppliedTag}>
                          <Check size={11} aria-hidden="true" />
                          {mode === "auto" ? "Auto-applied" : "Saved"}
                        </span>
                      </div>
                    </div>

                    <div className={s.pandaDraftBody}>
                      <div className={s.pandaDraftTitle}>
                        <strong>Morning Launch Checklist</strong>
                        <small>General · 3 steps</small>
                      </div>
                      <ol className={s.pandaStepList}>
                        <li>
                          <span>1</span> Check calendar &amp; due dates{" "}
                          <time>5m</time>
                        </li>
                        <li>
                          <span>2</span> Review top priority milestone{" "}
                          <time>10m</time>
                        </li>
                        <li>
                          <span>3</span> Start uninterrupted focus timer{" "}
                          <time>25m</time>
                        </li>
                      </ol>
                      <p className={s.pandaScannerPass}>
                        <ShieldCheck size={13} aria-hidden="true" />
                        Secret Scanner passed · stays private until you publish
                        in Builder
                      </p>
                    </div>

                    <div className={s.pandaCardFooter}>
                      <a href="/login" className={s.pandaLinkBtn}>
                        Open Draft in Builder{" "}
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                      <button
                        type="button"
                        className={s.pandaGhostBtn}
                        onClick={() => setDraftSaved(false)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Undo
                      </button>
                    </div>
                  </div>
                ) : mode === "auto" ? (
                  <div className={s.pandaUndoneCard}>
                    <div>
                      <strong>Private draft removed</strong>
                      <p>
                        Morning Launch Checklist was cleanly deleted by Undo.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={s.pandaPrimaryBtn}
                      onClick={() => setDraftSaved(true)}
                    >
                      Draft again
                    </button>
                  </div>
                ) : (
                  <div className={s.pandaProposal}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <BookOpen size={13} aria-hidden="true" />
                        OPERATION DRAFT · REVIEW
                      </span>
                      <span className={s.pandaDraftTag}>
                        <Lock size={10} aria-hidden="true" /> Private Draft
                      </span>
                    </div>
                    <div className={s.pandaDraftBody}>
                      <div className={s.pandaDraftTitle}>
                        <strong>Morning Launch Checklist</strong>
                        <small>General · 3 steps · 0 secret advisories</small>
                      </div>
                      <ol className={s.pandaStepList}>
                        <li>
                          <span>1</span> Check calendar &amp; due dates{" "}
                          <time>5m</time>
                        </li>
                        <li>
                          <span>2</span> Review top priority milestone{" "}
                          <time>10m</time>
                        </li>
                        <li>
                          <span>3</span> Start uninterrupted focus timer{" "}
                          <time>25m</time>
                        </li>
                      </ol>
                    </div>
                    <div className={s.pandaCardFooter}>
                      <span>Never published without your approval</span>
                      <button
                        type="button"
                        className={s.pandaPrimaryBtn}
                        onClick={() => setDraftSaved(true)}
                      >
                        Save as Private Draft
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* SCENARIO 4: SINGLE-TRANSACTION WORKSPACE PLAN */}
            {scenario === "plan" && (
              <div className={s.pandaCardStack}>
                {planApplied ? (
                  <div className={s.pandaReceipt}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <CheckSquare2 size={13} aria-hidden="true" />
                        WORKSPACE PLAN
                      </span>
                      <span className={s.pandaAppliedTag}>
                        <Check size={11} aria-hidden="true" />
                        {mode === "auto" ? "Auto-applied" : "Approved"}
                      </span>
                    </div>
                    <ul className={s.pandaReceiptRows}>
                      <li>
                        <span className={s.pandaRowIconText}>
                          <CheckSquare2 size={13} aria-hidden="true" />
                          Task · Ship release notes
                        </span>
                        <span className={s.pandaMonoTag}>Tomorrow</span>
                      </li>
                      <li>
                        <span className={s.pandaRowIconText}>
                          <FileText size={13} aria-hidden="true" />
                          Linked note · Release checklist
                        </span>
                        <span className={s.pandaMonoTag}>Attached</span>
                      </li>
                      <li>
                        <span className={s.pandaRowIconText}>
                          <Bell size={13} aria-hidden="true" />
                          Reminder · Push &amp; in-app
                        </span>
                        <span className={s.pandaMonoTag}>09:00</span>
                      </li>
                    </ul>
                    <div className={s.pandaCardFooter}>
                      <span>Committed atomically in 1 transaction</span>
                      <button
                        type="button"
                        className={s.pandaGhostBtn}
                        onClick={() => setPlanApplied(false)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Undo all
                      </button>
                    </div>
                  </div>
                ) : mode === "auto" ? (
                  <div className={s.pandaUndoneCard}>
                    <div>
                      <strong>Workspace plan undone</strong>
                      <p>
                        Task, linked note, and timed reminder were rolled back
                        together.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={s.pandaPrimaryBtn}
                      onClick={() => setPlanApplied(true)}
                    >
                      Run again
                    </button>
                  </div>
                ) : (
                  <div className={s.pandaProposal}>
                    <div className={s.pandaCardTop}>
                      <span className={s.pandaCardKicker}>
                        <CheckSquare2 size={13} aria-hidden="true" />
                        WORKSPACE PLAN · REVIEW
                      </span>
                      <span className={s.pandaMonoTag}>1 approval</span>
                    </div>
                    <div className={s.pandaCheckList}>
                      {(
                        [
                          {
                            title: "Create task: Ship release notes",
                            meta: "Due tomorrow",
                          },
                          {
                            title: "Attach linked markdown note",
                            meta: "Release checklist",
                          },
                          {
                            title: "Schedule 09:00 reminder",
                            meta: "Push + in-app",
                          },
                        ] as const
                      ).map((row, idx) => (
                        <label key={row.title} className={s.pandaCheckRow}>
                          <input
                            type="checkbox"
                            checked={planChecked[idx]}
                            onChange={() =>
                              setPlanChecked((prev) =>
                                prev.map((v, i) => (i === idx ? !v : v)) as [
                                  boolean,
                                  boolean,
                                  boolean,
                                ],
                              )
                            }
                          />
                          <span>
                            <strong>{row.title}</strong>
                            <small>{row.meta}</small>
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className={s.pandaCardFooter}>
                      <span>Selective approval · rollback-safe</span>
                      <button
                        type="button"
                        className={s.pandaPrimaryBtn}
                        disabled={selectedPlanCount === 0}
                        onClick={() => setPlanApplied(true)}
                      >
                        Approve selected ({selectedPlanCount})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className={s.pandaDrawerFoot}>
            <span>
              {mode === "auto"
                ? "Auto Mode (Full Access) · Executes clear requests with 24h Undo"
                : "Review Mode · Approve every action before Panda writes to Folio"}
            </span>
          </div>
        </div>
      </div>

      {/* 4-Stage Visual Architecture Strip: HOW Panda works */}
      <ol
        className={s.pandaPipeline}
        aria-label="How Panda works safely"
        data-reveal=""
      >
        {PIPELINE_STEPS.map(({ step, title, body, icon: Icon }) => (
          <li key={step} className={s.pandaPipeStep}>
            <div className={s.pandaPipeHead}>
              <span className={s.pandaPipeIcon} aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className={s.pandaPipeNum}>{step}</span>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
