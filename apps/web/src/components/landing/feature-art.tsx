import {
  BellRing,
  Check,
  CheckCheck,
  FileText,
  Flag,
  FolderOpen,
  Layers3,
  ListChecks,
  LockKeyhole,
  NotebookPen,
  Play,
  Repeat2,
  Sparkles,
  UsersRound,
  Workflow,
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

function BlueprintArt() {
  return (
    <div className={s.stepsArt}>
      <span>
        <ListChecks size={19} />
      </span>
      <i />
      <span>
        <Play size={19} />
      </span>
      <i />
      <span>
        <Flag size={19} />
      </span>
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

function TimelineArt() {
  return (
    <div className={s.timelineArt}>
      <i />
      <i />
      <i />
      <i />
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

function ReminderArt() {
  return (
    <div className={s.bellArt}>
      <span />
      <span />
      <BellRing size={40} strokeWidth={1.45} />
    </div>
  );
}

function AgentBundleArt() {
  return (
    <div className={s.taskArt}>
      <span>
        <Check /> New project · Q4 Launch
      </span>
      <span>
        <Check /> Task + kickoff note + 9 AM reminder
      </span>
      <span>
        <Check /> Auto-applied · 1-click Undo
      </span>
    </div>
  );
}

const features = [
  {
    title: "Agentic workflows",
    description:
      "Ask Panda to bundle projects, tasks, notes, habits, and edits in one prompt — in Auto or Review Mode.",
    art: AgentBundleArt,
    wide: true,
  },
  {
    title: "Quick capture",
    description: "Turn a thought into a task while it’s still fresh.",
    art: CaptureArt,
  },
  {
    title: "Daily tasks",
    description: "Keep today’s work in sight.",
    art: TasksArt,
  },
  {
    title: "Shared projects",
    description: "Give your team a common place for tasks and notes.",
    art: ProjectArt,
    wide: true,
  },
  {
    title: "Timed reminders",
    description: "Pick a time to come back to a task or note.",
    art: ReminderArt,
  },
  {
    title: "Habit tracking",
    description: "See how your routines take shape across a month.",
    art: HabitArt,
    wide: true,
  },
  {
    title: "Markdown notes",
    description: "Write, tag, and find your thinking again.",
    art: NotesArt,
  },
  {
    title: "Guided blueprints",
    description: "Follow a repeatable process one step at a time.",
    art: BlueprintArt,
    wide: true,
  },
  {
    title: "Upcoming work",
    description: "Look ahead to the tasks coming due.",
    art: TimelineArt,
  },
  {
    title: "Accountability circle",
    description: "Share selected habits with people you trust.",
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
    title: "Ask Panda in plain language",
    text: "Create a project with nested tasks, notes, reminders, and unrelated personal to-dos in one prompt — or refine anything you just made without duplicates.",
    icon: Sparkles,
    detail: "Panda · Auto Mode",
    rows: [
      "Create Q4 Launch + checklist + kickoff note",
      "Updated title & moved reminder to 09:00",
      "4 workspace changes applied atomically",
    ],
    badge: "Auto-applied · Undo ready",
  },
  {
    title: "Catch the thought",
    text: "Write a task in everyday language. Add a time or a reminder before it slips away.",
    icon: NotebookPen,
    detail: "Quick capture",
    rows: [
      "Review draft tomorrow at 2pm",
      "Task · Review draft",
      "Due · Tomorrow, 14:00",
    ],
    badge: "Added to Inbox",
  },
  {
    title: "Build the routine",
    text: "Check off habits as you go. Your calendar keeps the full picture, including the days you rest.",
    icon: Repeat2,
    detail: "Habit check-in",
    rows: ["Read a chapter", "Monthly view", "Today · Completed"],
    badge: "Check-in saved",
  },
  {
    title: "Bring others in",
    text: "Invite a project teammate or open a habit review to someone in your circle. You choose what they can see.",
    icon: UsersRound,
    detail: "Circle review",
    rows: ["Evening walk", "Shared with your circle", "Weekly review window"],
    badge: "Ready for review",
  },
];

export function WorkflowTour() {
  return (
    <fieldset className={s.workflow} data-reveal="">
      <legend className="sr-only">Explore a Folio workflow</legend>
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
                <Icon aria-hidden="true" size={20} />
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

export function PrinciplesArt({ kind }: { kind: "private" | "connected" }) {
  const icons =
    kind === "private"
      ? [LockKeyhole, UsersRound, CheckCheck]
      : [ListChecks, Workflow, Layers3];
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
