import {
  BellRing,
  Check,
  CheckCheck,
  FileText,
  FolderOpen,
  LockKeyhole,
  NotebookPen,
  Repeat2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import s from "./landing.module.css";

function CaptureArt() {
  return (
    <div className={s.captureArt}>
      <kbd>⌘ K</kbd>
      <span>
        Review draft mid-June <i />
      </span>
    </div>
  );
}

function HabitArt() {
  // A sample month, with lighter cells for missed and upcoming days.
  return (
    <div className={s.matrixArt}>
      {Array.from({ length: 31 }, (_, i) => (
        <i
          key={i}
          data-level={i > 24 ? 0 : [2, 1, 3, 2, 0, 3, 1][i % 7]}
          style={{ transitionDelay: `${(i % 8) * 28}ms` }}
        />
      ))}
    </div>
  );
}

function ProjectArt() {
  return (
    <div className={s.foldersArt}>
      <FolderOpen size={34} />
      <span />
      <FolderOpen size={46} />
      <span />
      <FolderOpen size={34} />
    </div>
  );
}

function NotesArt() {
  return (
    <div className={s.notesArt}>
      <i />
      <i />
      <span>
        <FileText size={22} />
        <b />
        <b />
        <b />
      </span>
    </div>
  );
}

function CircleArt() {
  return (
    <div className={s.circleArt}>
      <i />
      <b />
      <span>
        <UsersRound size={26} />
      </span>
    </div>
  );
}

function TasksArt() {
  return (
    <div className={s.taskArt}>
      <span>
        <Check /> Draft outline
      </span>
      <span>
        <Check /> First review
      </span>
      <span className={s.taskArtPending}>
        <i /> Share the draft
      </span>
    </div>
  );
}

/** Six tiles, two of them double width: every row is full at four, two and one columns. */
export const features = [
  {
    title: "Quick capture",
    description: "Press ⌘K and type it the way you would say it, date and all.",
    art: CaptureArt,
  },
  {
    title: "Today and Upcoming",
    description: "See what needs you now, and what is on its way.",
    art: TasksArt,
  },
  {
    title: "Shared projects",
    description: "Give a team one place for its tasks and notes, and decide who can edit or only look.",
    art: ProjectArt,
    wide: true,
  },
  {
    title: "Honest habits",
    description: "A real calendar month for every habit. Rest days stay visible, and a missed day is just a missed day.",
    art: HabitArt,
    wide: true,
  },
  {
    title: "Notes you can find again",
    description: "Write in Markdown, add tags, search everything.",
    art: NotesArt,
  },
  {
    title: "A circle that cheers",
    description: "Share chosen habits with people you trust.",
    art: CircleArt,
  },
];

export function FeatureGrid() {
  return (
    <ul className={s.featureGrid}>
      {features.map(({ title, description, art: Art, wide }, idx) => (
        <li
          key={title}
          className={wide ? s.wideTile : undefined}
          data-reveal=""
          style={{ "--reveal-delay": `${(idx % 3) * 55}ms` } as React.CSSProperties}
        >
          <div className={s.featureArt} aria-hidden="true">
            <Art />
          </div>
          <h3>{title}</h3>
          <p>{description}</p>
        </li>
      ))}
    </ul>
  );
}

const workflows: {
  title: string;
  text: string;
  icon: LucideIcon;
  detail: string;
  rows: string[];
  badge: string;
}[] = [
  {
    title: "Write it down",
    text: "Type it the way you would say it. Folio picks out the date and the time.",
    icon: NotebookPen,
    detail: "Quick capture",
    rows: [
      "“Review draft tomorrow at 2pm”",
      "Task · Review draft",
      "Due · Tomorrow, 14:00",
    ],
    badge: "Added to your tasks",
  },
  {
    title: "Let Panda arrange it",
    text: "Ask for a project, a note and a reminder in one sentence. Look over the plan, then approve it.",
    icon: Sparkles,
    detail: "Panda’s plan",
    rows: ["Project · Q4 Launch", "Note · Kickoff", "Reminder · 09:00"],
    badge: "3 changes approved",
  },
  {
    title: "Hear about it in time",
    text: "Pick a moment and Folio brings it back: in the app, on your phone, or by email.",
    icon: BellRing,
    detail: "Reminder",
    rows: ["Review draft", "Tomorrow, 14:00", "In the app and on your phone"],
    badge: "Reminder set",
  },
  {
    title: "Check in and look back",
    text: "Tick habits off as you go. The calendar keeps the full picture, including the days you rest.",
    icon: Repeat2,
    detail: "Habit check-in",
    rows: ["Read a chapter", "This month · 18 days", "Today · Done"],
    badge: "Check-in saved",
  },
];

export function WorkflowTour() {
  return (
    <fieldset className={s.workflow} data-reveal="">
      <legend className="sr-only">Follow a thought through Folio</legend>
      {workflows.map(
        ({ title, text, icon: Icon, detail, rows, badge }, index) => (
          <div className={s.workflowOption} key={title}>
            <input
              id={`workflow-${index}`}
              type="radio"
              name="folio-workflow"
              defaultChecked={index === 0}
              aria-labelledby={`workflow-title-${index}`}
              aria-describedby={`workflow-copy-${index}`}
            />
            <label htmlFor={`workflow-${index}`}>
              <span className={s.workflowTitle}>
                <span className={s.workflowStep} aria-hidden="true">
                  {index + 1}
                </span>
                <strong id={`workflow-title-${index}`}>{title}</strong>
                <span className={s.workflowArrow} aria-hidden="true">
                  ↗
                </span>
              </span>
              <span className={s.fold}>
                <span id={`workflow-copy-${index}`}>{text}</span>
              </span>
            </label>
            <div className={s.workflowVisual} aria-hidden="true">
              <div className={s.workflowWindow}>
                <div className={s.workflowHead}>
                  <Icon size={17} />
                  {detail}
                  <span>Folio</span>
                </div>
                {rows.map((row, i) => (
                  <div
                    className={s.workflowRow}
                    key={row}
                    style={{ "--row-i": i } as React.CSSProperties}
                  >
                    <i />
                    {row}
                    {i === 2 && <Check size={14} />}
                  </div>
                ))}
              </div>
              <div className={s.workflowBadge}>
                <CheckCheck size={16} />
                {badge}
              </div>
            </div>
          </div>
        ),
      )}
    </fieldset>
  );
}

export function PrinciplesArt({ kind }: { kind: "limits" | "private" }) {
  const icons =
    kind === "limits"
      ? [ShieldCheck, CheckCheck, RotateCcw]
      : [LockKeyhole, UsersRound, CheckCheck];
  return (
    <div aria-hidden="true" className={s.principleIcons}>
      {icons.map((Icon, idx) => (
        <span key={Icon.displayName ?? idx}>
          <Icon size={19} />
        </span>
      ))}
    </div>
  );
}
