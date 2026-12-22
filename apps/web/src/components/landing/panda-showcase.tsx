"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import {
  BarChart3,
  Bell,
  CalendarCheck2,
  Check,
  CheckSquare2,
  FileText,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  X,
  Zap,
  type LucideIcon,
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
          width={84}
          height={84}
          className={s.pandaFallbackImg}
        />
      </div>
    ),
  },
);

type ScenarioId = "habits" | "progress" | "whatif" | "plan";
type AgentMode = "auto" | "review";
type HabitStatus = "done" | "missed" | "skipped";

const SCENARIOS: readonly {
  id: ScenarioId;
  label: string;
  hint: string;
  prompt: string;
  activity: string;
  icon: LucideIcon;
}[] = [
  {
    id: "habits",
    label: "Log my habits",
    hint: "Say how today went",
    prompt: "I went for my evening walk but missed the 5 am wake-up",
    activity: "Checked today’s habits",
    icon: CalendarCheck2,
  },
  {
    id: "progress",
    label: "Show my progress",
    hint: "Get a chart and the story behind it",
    prompt: "How did my habits go over the last four weeks?",
    activity: "Read four weeks of check-ins",
    icon: BarChart3,
  },
  {
    id: "whatif",
    label: "Try a what-if",
    hint: "Play with a small tool made for you",
    prompt: "When will I finish my open tasks if I do a few each day?",
    activity: "Counted your open tasks",
    icon: SlidersHorizontal,
  },
  {
    id: "plan",
    label: "Plan several things",
    hint: "A task, a note and a reminder together",
    prompt: "Ship release notes tomorrow, with a checklist note and a 9 am reminder",
    activity: "Prepared three changes",
    icon: CheckSquare2,
  },
];

const HABITS = ["Evening walk", "Wake up at 5 am"] as const;
const STATUS_LABEL: Record<HabitStatus, string> = {
  done: "Done",
  missed: "Missed",
  skipped: "Skipped",
};

/** Three daily habits, so 21 check-ins a week. Every figure in the reply is derived from these counts. */
const WEEKLY_SCHEDULED = 21;
export const PROGRESS_WEEKS = [15, 16, 18, 20] as const;
export const PROGRESS_HABITS = [
  { name: "Read a chapter", done: 26 },
  { name: "Write a page", done: 23 },
  { name: "Evening walk", done: 20 },
] as const;
const percent = (part: number, whole: number) =>
  Math.round((part / whole) * 100);
const progressDone = PROGRESS_WEEKS.reduce((sum, value) => sum + value, 0);
const progressRate = percent(
  progressDone,
  WEEKLY_SCHEDULED * PROGRESS_WEEKS.length,
);

const PLAN = [
  { icon: CheckSquare2, kind: "Task", title: "Ship release notes", meta: "Tomorrow" },
  { icon: FileText, kind: "Note", title: "Release checklist", meta: "Linked" },
  { icon: Bell, kind: "Reminder", title: "Tomorrow morning", meta: "09:00" },
] as const;

const OPEN_TASKS = 12;

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/** Reveals a reply word by word, the way Panda writes in the app. Instant with reduced motion or no script. */
function useStreamedReply(text: string, run: number) {
  const words = text.split(" ");
  const [progress, setProgress] = useState({ run: 0, shown: Infinity });
  const streaming = run > 0;

  useEffect(() => {
    if (!streaming) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    if (reduce) return;
    let shown = 0;
    const timer = window.setInterval(() => {
      shown += 1;
      setProgress({ run, shown });
      if (shown >= words.length) window.clearInterval(timer);
    }, 38);
    return () => {
      window.clearInterval(timer);
      setProgress({ run, shown: Infinity });
    };
  }, [run, streaming, words.length]);

  const shown = progress.run === run ? progress.shown : Infinity;
  return { visible: words.slice(0, shown).join(" "), done: shown >= words.length };
}

/** `**bold**` only: the demo copy is ours, so nothing else is needed. */
function Prose({ text }: { text: string }) {
  return text.split("**").map((part, index) =>
    index % 2 === 1 ? <strong key={index}>{part}</strong> : part,
  );
}

function StatusPill({ status }: { status: HabitStatus }) {
  const className = {
    done: s.pandaPillDone,
    missed: s.pandaPillMissed,
    skipped: s.pandaPillSkipped,
  }[status];
  return (
    <span className={className}>
      {status === "done" ? <Check size={11} aria-hidden="true" /> : null}
      {status === "missed" ? <X size={11} aria-hidden="true" /> : null}
      {STATUS_LABEL[status]}
    </span>
  );
}

function ReplyActions({
  note,
  children,
}: {
  note: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={s.replyActions}>
      <span>{note}</span>
      {children}
    </div>
  );
}

function AppliedActions({ onUndo }: { onUndo: () => void }) {
  return (
    <ReplyActions
      note={
        <>
          <Check size={13} aria-hidden="true" /> Saved to your workspace
        </>
      }
    >
      <button type="button" className={s.pandaGhostBtn} onClick={onUndo}>
        <RotateCcw size={12} aria-hidden="true" />
        Undo
      </button>
    </ReplyActions>
  );
}

function ProgressReply() {
  const [week, setWeek] = useState(PROGRESS_WEEKS.length - 1);
  const done = PROGRESS_WEEKS[week] ?? 0;
  return (
    <figure className={s.replyFigure}>
      <figcaption>
        <strong>Check-ins kept each week</strong>
        <span aria-live="polite">
          Week {week + 1}: {done} of {WEEKLY_SCHEDULED}
        </span>
      </figcaption>
      <div className={s.weekBars} role="group" aria-label="Pick a week">
        {PROGRESS_WEEKS.map((value, index) => (
          <button
            key={index}
            type="button"
            aria-pressed={week === index}
            aria-label={`Week ${index + 1}, ${percent(value, WEEKLY_SCHEDULED)} percent`}
            onClick={() => setWeek(index)}
          >
            <b>{percent(value, WEEKLY_SCHEDULED)}%</b>
            <i
              style={
                {
                  "--share": value / WEEKLY_SCHEDULED,
                  "--bar-i": index,
                } as CSSProperties
              }
            />
            <small>Week {index + 1}</small>
          </button>
        ))}
      </div>
      <ul className={s.habitShares}>
        {PROGRESS_HABITS.map(({ name, done: kept }) => (
          <li key={name}>
            <span>{name}</span>
            <i
              aria-hidden="true"
              style={{ "--share": kept / 28 } as CSSProperties}
            />
            <small>{kept} of 28 days</small>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function WhatIfReply() {
  const [perDay, setPerDay] = useState(3);
  const days = Math.ceil(OPEN_TASKS / perDay);
  const id = useId();
  return (
    <div className={s.whatIf}>
      <label htmlFor={id}>
        Tasks a day <output htmlFor={id}>{perDay}</output>
      </label>
      <input
        id={id}
        type="range"
        min={1}
        max={6}
        value={perDay}
        onChange={(event) => setPerDay(Number(event.target.value))}
      />
      <p aria-live="polite">
        All {OPEN_TASKS} done in <strong>{plural(days, "day")}</strong>
      </p>
      <div className={s.whatIfDays} aria-hidden="true">
        {Array.from({ length: OPEN_TASKS }, (_, index) => (
          <i key={index} data-on={index < days ? "" : undefined} />
        ))}
      </div>
    </div>
  );
}

export function PandaShowcase() {
  const [scenario, setScenario] = useState<ScenarioId>("progress");
  const [mode, setMode] = useState<AgentMode>("review");
  const [run, setRun] = useState(0);
  const [applied, setApplied] = useState(false);
  const [statuses, setStatuses] = useState<HabitStatus[]>(["done", "missed"]);
  const [picked, setPicked] = useState([true, true, true]);

  const active = SCENARIOS.find((item) => item.id === scenario) ?? SCENARIOS[0]!;
  const changes = scenario === "habits" || scenario === "plan";
  const pickedCount = picked.filter(Boolean).length;
  const shownPlan = applied ? PLAN.filter((_, index) => picked[index]) : PLAN;

  const reply = {
    habits: applied
      ? `Done. Your walk counts as **${STATUS_LABEL[statuses[0]!].toLowerCase()}** and the early start as **${STATUS_LABEL[statuses[1]!].toLowerCase()}** for today.`
      : "Here is what I would log for today. Change anything that isn’t right.",
    progress: `You kept **${progressRate}%** of your check-ins, and every week was better than the one before. Reading is your steadiest habit; the **evening walk** is the one to watch.`,
    whatif: `You have **${OPEN_TASKS} open tasks**. Move the slider to see when you would be finished.`,
    plan: applied
      ? `All set. I added ${plural(pickedCount, "item")} and linked them together.`
      : "This is the plan. Untick anything you don’t want.",
  }[scenario];
  const { visible, done } = useStreamedReply(reply, run);

  const start = (nextScenario: ScenarioId, nextMode: AgentMode) => {
    setScenario(nextScenario);
    setMode(nextMode);
    setApplied(nextMode === "auto");
    setStatuses(["done", "missed"]);
    setPicked([true, true, true]);
    setRun((value) => value + 1);
  };
  const settle = (nextApplied: boolean) => {
    setApplied(nextApplied);
    setRun((value) => value + 1);
  };

  return (
    <div
      className={s.pandaStudio}
      data-reveal=""
      role="group"
      aria-label="Interactive Panda demo"
    >
      <div className={s.pandaLeft}>
        <div className={s.pandaStage}>
          <div className={s.pandaMascotWrap}>
            <Panda3DMascot size={112} />
          </div>
          <p className={s.pandaStageHint}>
            Pick a request and watch the answer arrive. This is sample data, so
            press anything you like.
          </p>
        </div>

        <fieldset className={s.askList}>
          <legend>Ask Panda to…</legend>
          {SCENARIOS.map(({ id, label, hint, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === scenario}
              onClick={() => start(id, mode)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                <small>{hint}</small>
              </span>
            </button>
          ))}
        </fieldset>

        <fieldset className={s.modePicker}>
          <legend>How changes are made</legend>
          <div className={s.pandaModeSwitch}>
            {(
              [
                ["review", "Review Mode", ShieldCheck],
                ["auto", "Auto Mode", Zap],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={mode === id}
                onClick={() => start(changes ? scenario : "habits", id)}
                className={s.pandaModeBtn}
              >
                <Icon size={14} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          <p className={s.pandaModeCaption}>
            {mode === "auto"
              ? "Panda carries out clear requests straight away. Bigger changes still wait for you."
              : "Panda shows you every change first. Nothing is saved until you approve it."}
          </p>
        </fieldset>
      </div>

      <div className={s.pandaDrawer}>
        <div className={s.pandaDrawerHead}>
          <div className={s.pandaDrawerBrand}>
            <PandaIcon size={20} />
            <strong>Panda</strong>
          </div>
          <kbd className={s.pandaShortcut}>⌘J</kbd>
        </div>

        <div className={s.pandaTranscript}>
          <p className={s.pandaUserBubble}>{active.prompt}</p>
          <p className={s.pandaTrace}>
            <Check size={12} aria-hidden="true" />
            {active.activity}
          </p>

          <div>
            <p className={s.replyText} aria-hidden={done ? undefined : true}>
              <Prose text={visible} />
              {done ? null : <span className={s.replyCaret} />}
            </p>
            <p className="sr-only" aria-live="polite">
              {run > 0 && !done ? reply.replaceAll("**", "") : null}
            </p>

            {done ? (
              <div key={`${scenario}-${run}`} className={s.replyBody}>
                {scenario === "progress" && <ProgressReply />}
                {scenario === "whatif" && <WhatIfReply />}

                {scenario === "habits" && (
                  <>
                    <ul className={s.replyRows}>
                      {HABITS.map((title, index) => (
                        <li key={title}>
                          <strong>{title}</strong>
                          {applied ? (
                            <StatusPill status={statuses[index]!} />
                          ) : (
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
                                    data-tone={status}
                                    aria-pressed={statuses[index] === status}
                                    onClick={() =>
                                      setStatuses((prev) =>
                                        prev.map((value, i) =>
                                          i === index ? status : value,
                                        ),
                                      )
                                    }
                                  >
                                    {STATUS_LABEL[status]}
                                  </button>
                                ),
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                    {applied ? (
                      <AppliedActions onUndo={() => settle(false)} />
                    ) : (
                      <ReplyActions note="Nothing is saved yet">
                        <button
                          type="button"
                          className={s.pandaPrimaryBtn}
                          onClick={() => settle(true)}
                        >
                          Log both
                        </button>
                      </ReplyActions>
                    )}
                  </>
                )}

                {scenario === "plan" && (
                  <>
                    <ul className={s.replyRows}>
                      {shownPlan.map(({ icon: Icon, kind, title, meta }) => {
                        const index = PLAN.findIndex((row) => row.kind === kind);
                        const content = (
                          <>
                            <Icon size={14} aria-hidden="true" />
                            <span>
                              <strong>{title}</strong>
                              <small>{kind}</small>
                            </span>
                          </>
                        );
                        return (
                          <li key={kind}>
                            {applied ? (
                              <div className={s.planRow}>{content}</div>
                            ) : (
                              <label className={s.planRow}>
                                <input
                                  type="checkbox"
                                  checked={picked[index]}
                                  onChange={() =>
                                    setPicked((prev) =>
                                      prev.map((value, i) =>
                                        i === index ? !value : value,
                                      ),
                                    )
                                  }
                                />
                                {content}
                              </label>
                            )}
                            <small>{meta}</small>
                          </li>
                        );
                      })}
                    </ul>
                    {applied ? (
                      <AppliedActions onUndo={() => settle(false)} />
                    ) : (
                      <ReplyActions note="Nothing is saved yet">
                        <button
                          type="button"
                          className={s.pandaPrimaryBtn}
                          disabled={pickedCount === 0}
                          onClick={() => settle(true)}
                        >
                          Approve {plural(pickedCount, "item")}
                        </button>
                      </ReplyActions>
                    )}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
