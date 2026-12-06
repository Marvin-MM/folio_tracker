"use client";

import { useState, type CSSProperties } from "react";
import {
  Bell,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  UsersRound,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-mark";
import s from "./landing.module.css";

const views = [
  { name: "Today", icon: CalendarDays },
  { name: "Habits", icon: CircleCheck },
  { name: "Circle", icon: UsersRound },
] as const;
const tasks = [
  { title: "Sketch the project outline", time: "09:30" },
  { title: "Review the first draft", time: "14:00" },
  { title: "Plan tomorrow", time: "17:00" },
];
const habitNames = ["Read a chapter", "Take a walk", "Write a page"];
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const initialCheckins = [
  [true, true, false, true, true, false, false],
  [true, true, true, true, false, true, false],
  [true, false, true, false, true, false, false],
];
const weekTasks = [3, 5, 4, 7, 4, 2];

export function WorkspacePreview() {
  const [view, setView] = useState<(typeof views)[number]["name"]>("Today");
  const [done, setDone] = useState([true, false, false]);
  const [checkins, setCheckins] = useState(initialCheckins);
  const [acknowledged, setAcknowledged] = useState(false);
  const completed = done.filter(Boolean).length;
  const bars = [...weekTasks, completed];
  const nextReminder = tasks.find((_, index) => !done[index]);
  return (
    <section className={s.dashboard} aria-label="Interactive workspace preview">
      <div className={s.windowBar}>
        <span className={s.traffic} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span>Folio workspace preview</span>
        <span className={s.windowIcon} aria-hidden="true">
          <i />
          <i />
        </span>
      </div>
      <div className={s.dashBody}>
        <div className={s.dashSidebar}>
          <div className={s.dashBrand}>
            <BrandLogo height={18} />
          </div>
          <div className={s.dashNav} role="group" aria-label="Preview views">
            {views.map(({ name, icon: Icon }) => (
              <button
                key={name}
                type="button"
                aria-pressed={view === name}
                onClick={() => setView(name)}
              >
                <Icon size={15} aria-hidden="true" />
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className={s.dashContent}>
          <div className={s.dashHeading}>
            <h2>{view}</h2>
            <span>
              <span className={s.liveDot} /> Sample workspace
            </span>
          </div>
          {view === "Today" && (
            <div key={view} className={s.dashPanels}>
              <div className={s.panel}>
                <div className={s.panelHeading}>
                  Your tasks <span>{completed} / 3</span>
                </div>
                <div className={s.taskList}>
                  {tasks.map(({ title, time }, i) => (
                    <label key={title} className={s.task}>
                      <input
                        type="checkbox"
                        checked={done[i]}
                        onChange={() =>
                          setDone((prev) =>
                            prev.map((item, index) =>
                              index === i ? !item : item,
                            ),
                          )
                        }
                      />
                      <span className={s.checkbox} aria-hidden="true">
                        {done[i] && <Check size={12} />}
                      </span>
                      <span>{title}</span>
                      <small>{time}</small>
                    </label>
                  ))}
                </div>
              </div>
              <div className={s.panel}>
                <div className={s.panelHeading}>
                  Week in view <CalendarDays size={14} aria-hidden="true" />
                </div>
                <div
                  className={s.barChart}
                  role="img"
                  aria-label={`Completed tasks this week. ${bars.map((v, i) => weekdays[i] + " " + v).join(", ")}.`}
                >
                  {bars.map((v, i) => {
                    const ratio = Math.max(0.06, (v / 7) * 0.92 + 0.04);
                    return (
                      <div key={weekdays[i]} className={s.barColumn}>
                        <div className={s.barTrack}>
                          <i
                            style={
                              {
                                transform: `scaleY(${ratio.toFixed(3)})`,
                              } as CSSProperties
                            }
                          />
                        </div>
                        <span>{weekdays[i]?.[0]}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {view === "Habits" && (
            <div key={view} className={s.panel}>
              <div className={s.panelHeading}>
                Weekly check-ins <span>Sample week</span>
              </div>
              <div className={s.habitGrid}>
                <div className={s.habitRow}>
                  <span />
                  {weekdays.map((day) => (
                    <small key={day}>{day[0]}</small>
                  ))}
                </div>
                {habitNames.map((name, row) => (
                  <div key={name} className={s.habitRow}>
                    <span>{name}</span>
                    {weekdays.map((day, col) => (
                      <button
                        key={day}
                        type="button"
                        aria-label={`${name}, ${day}`}
                        aria-pressed={checkins[row]?.[col]}
                        onClick={() =>
                          setCheckins((prev) =>
                            prev.map((week, i) =>
                              i === row
                                ? week.map((v, j) => (j === col ? !v : v))
                                : week,
                            ),
                          )
                        }
                      >
                        {checkins[row]?.[col] ? (
                          <Check size={13} />
                        ) : (
                          <CircleDashed size={12} />
                        )}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
          {view === "Circle" && (
            <div key={view} className={s.panel}>
              <div className={s.panelHeading}>
                Accountability circle{" "}
                <UsersRound size={15} aria-hidden="true" />
              </div>
              <div className={s.circleReview}>
                <span className={s.personIcon}>
                  <BookOpen size={22} />
                </span>
                <div>
                  <strong>Read a chapter</strong>
                  <small>Shared with you for a weekly check-in</small>
                </div>
              </div>
              <button
                type="button"
                className={s.ack}
                aria-pressed={acknowledged}
                onClick={() => setAcknowledged((v) => !v)}
              >
                {acknowledged ? (
                  <Check size={14} />
                ) : (
                  <ChevronRight size={14} />
                )}{" "}
                {acknowledged ? "Acknowledged" : "Acknowledge check-in"}
              </button>
            </div>
          )}
          <div className={s.dashFooter}>
            <Bell size={13} aria-hidden="true" />
            {nextReminder ? (
              <>
                Next reminder <b>{nextReminder.title}</b>
                <time>{nextReminder.time}</time>
              </>
            ) : (
              "No pending reminders"
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
