"use client";

import { useState, type ReactNode } from "react";
import { BellOff, Check, MoonStar } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import s from "./landing.module.css";

type MomentId = "morning" | "afternoon" | "evening" | "night";

const MOMENTS: readonly {
  id: MomentId;
  time: string;
  title: string;
  body: string;
}[] = [
  {
    id: "morning",
    time: "08:00",
    title: "Start with what matters today",
    body: "Open Today to see what is due and which habits are up. Ask Panda to move anything that won’t fit.",
  },
  {
    id: "afternoon",
    time: "14:00",
    title: "Get the reminder you asked for",
    body: "It arrives in the app, on your phone, or by email. Snooze it or mark it done without opening Folio.",
  },
  {
    id: "evening",
    time: "18:00",
    title: "One nudge, only if it helps",
    body: "If something is still open, Folio may send one nudge a day. When everything is done, it says nothing.",
  },
  {
    id: "night",
    time: "22:00",
    title: "Quiet until morning",
    body: "Nudges never come between 22:00 and 07:00. If you stop opening them, Folio pauses them by itself.",
  },
];

function Notification({
  title,
  body,
  time,
  children,
}: {
  title: string;
  body: string;
  time: string;
  children?: ReactNode;
}) {
  return (
    <div className={s.notice}>
      <div className={s.noticeHead}>
        <BrandMark size={18} />
        <span>Folio</span>
        <time>{time}</time>
      </div>
      <strong>{title}</strong>
      <p>{body}</p>
      {children}
    </div>
  );
}

export function DayWithFolio() {
  const [moment, setMoment] = useState<MomentId>("afternoon");
  const [handled, setHandled] = useState<"snoozed" | "done" | null>(null);
  const [allDone, setAllDone] = useState(false);

  return (
    <div className={s.day} data-reveal="">
      <fieldset className={s.dayMoments}>
        <legend className="sr-only">Pick a moment of the day</legend>
        {MOMENTS.map(({ id, time, title, body }) => (
          <label key={id} className={s.dayMoment}>
            <input
              type="radio"
              name="folio-day-moment"
              value={id}
              checked={moment === id}
              onChange={() => setMoment(id)}
            />
            <time>{time}</time>
            <span>
              <strong>{title}</strong>
              <span>{body}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className={s.dayStage}>
        <div key={moment} className={s.dayScreen} aria-live="polite">
          {moment === "morning" && (
            <div className={s.notice}>
              <div className={s.noticeHead}>
                <BrandMark size={18} />
                <span>Today</span>
                <time>08:00</time>
              </div>
              <ul className={s.dayList}>
                <li>
                  <i /> Call the landlord <small>14:00</small>
                </li>
                <li>
                  <i /> Send the first draft <small>Today</small>
                </li>
                <li>
                  <i /> Evening walk <small>Habit</small>
                </li>
              </ul>
            </div>
          )}

          {moment === "afternoon" && (
            <Notification
              time="14:00"
              title="Call the landlord"
              body="You asked to be reminded at 14:00."
            >
              {handled ? (
                <p className={s.noticeResult}>
                  <Check size={14} aria-hidden="true" />
                  {handled === "snoozed"
                    ? "Snoozed until 14:15"
                    : "Marked done"}
                  <button type="button" onClick={() => setHandled(null)}>
                    Try again
                  </button>
                </p>
              ) : (
                <div className={s.noticeActions}>
                  <button type="button" onClick={() => setHandled("snoozed")}>
                    Snooze 15 min
                  </button>
                  <button type="button" onClick={() => setHandled("done")}>
                    Mark done
                  </button>
                </div>
              )}
            </Notification>
          )}

          {moment === "evening" && (
            <>
              {allDone ? (
                <p className={s.dayQuiet}>
                  <BellOff size={20} aria-hidden="true" />
                  Everything is done, so there is no nudge today.
                </p>
              ) : (
                <Notification
                  time="18:00"
                  title="Evening walk is still open"
                  body="A short one still counts."
                />
              )}
              <label className={s.daySwitch}>
                <input
                  type="checkbox"
                  checked={allDone}
                  onChange={(event) => setAllDone(event.target.checked)}
                />
                I finished everything today
              </label>
            </>
          )}

          {moment === "night" && (
            <div className={s.dayNight}>
              <MoonStar size={26} aria-hidden="true" />
              <strong>No nudges until 07:00</strong>
              <div className={s.nightBar} aria-hidden="true">
                <i />
              </div>
              <div className={s.nightScale} aria-hidden="true">
                <span>18:00</span>
                <span>22:00</span>
                <span>07:00</span>
                <span>10:00</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
