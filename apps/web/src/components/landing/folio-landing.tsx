import { Fragment, type CSSProperties } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  CalendarCheck2,
  CheckSquare2,
  FolderKanban,
  ListChecks,
  NotebookPen,
  Plus,
  Sparkles,
} from "lucide-react";
import { BrandLogo, BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";
import { BlueprintPicker } from "./blueprint-picker";
import { DayWithFolio } from "./day-with-folio";
import { FeatureGrid, PrinciplesArt, WorkflowTour } from "./feature-art";
import { BlueprintSpatial3DOrbit, HeroSpatial3DCanvas } from "./landing-3d-client";
import { FilamentCanopy } from "./landing-art";
import { LandingMotion, MobileNav, SectionLinks } from "./landing-chrome";
import { PandaShowcase } from "./panda-showcase";
import { WorkspacePreview } from "./workspace-preview";
import s from "./landing.module.css";

interface LandingProps {
  emailPasswordEnabled: boolean;
  googleEnabled: boolean;
}

function Words({ text, offset = 0 }: { text: string; offset?: number }) {
  const words = text.split(" ");
  return words.map((word, index) => (
    <Fragment key={index}>
      <span
        className={s.word}
        style={{ "--wi": offset + index } as CSSProperties}
      >
        {word}
      </span>
      {index < words.length - 1 ? " " : ""}
    </Fragment>
  ));
}

function Wordmark({
  height = 24,
  decorative = false,
  priority = false,
}: {
  height?: number;
  decorative?: boolean;
  priority?: boolean;
}) {
  return (
    <span className={s.wordmark}>
      <BrandLogo height={height} decorative={decorative} priority={priority} />
    </span>
  );
}

function StartAction({ emailPasswordEnabled, googleEnabled }: LandingProps) {
  if (!emailPasswordEnabled && googleEnabled) {
    return (
      <div className={s.googleAction}>
        <div className={s.jsAction}>
          <GoogleAuthButton
            callbackURL="/app/today"
            googleEnabled
            hideConfigHint
          />
        </div>
        <noscript>
          <a className={s.primary} href="/login?callbackURL=%2Fapp%2Ftoday">
            Sign in to Folio <ArrowRight size={16} aria-hidden="true" />
          </a>
        </noscript>
      </div>
    );
  }
  return (
    <a
      className={s.primary}
      href={emailPasswordEnabled ? "/register" : "/login"}
    >
      {emailPasswordEnabled ? "Create your workspace" : "Open Folio"}
      <ArrowRight size={16} aria-hidden="true" />
    </a>
  );
}

const areas = [
  { label: "Tasks", icon: CheckSquare2 },
  { label: "Notes", icon: NotebookPen },
  { label: "Reminders", icon: Bell },
  { label: "Habits", icon: CalendarCheck2 },
  { label: "Projects", icon: FolderKanban },
  { label: "Blueprints", icon: ListChecks },
  { label: "Panda", icon: Sparkles },
];

export const questions = [
  {
    question: "Can Panda change things without asking me?",
    answer:
      "Only if you turn on Auto Mode, and then only for clear, everyday requests. In Review Mode every change waits for your approval. Either way you can undo a change for 24 hours.",
  },
  {
    question: "Will Folio flood me with notifications?",
    answer:
      "No. You get the reminders you set yourself. On top of that there is at most one nudge a day, never between 22:00 and 07:00, and you can change its time or switch it off in Settings.",
  },
  {
    question: "Who can see what I write?",
    answer:
      "Other people only see what you share. A project is visible to the people you invite, a habit to the friends you choose, and a blueprint to everyone only after you publish it.",
  },
  {
    question: "Does it work on my phone?",
    answer:
      "Yes. Folio runs in the browser and can be added to your home screen like an app. On an iPhone or iPad, add it to the home screen first if you want push notifications.",
  },
  {
    question: "Can I bring my habit history, or take it with me?",
    answer:
      "Both. You can import past check-ins, and export your habits as an Excel or CSV file whenever you like.",
  },
  {
    question: "What is a blueprint?",
    answer:
      "A checklist you can run again and again, one step at a time: a study session, a workout, a release. Write your own, ask Panda for a first draft, or start from one the community has published.",
  },
];

export function FolioLanding(props: LandingProps) {
  return (
    <div data-folio-landing="true" className={s.page} id="top">
      <LandingMotion />
      <a href="#main" className={s.skip}>
        Skip to content
      </a>
      <header className={s.header}>
        <div className={s.navbar}>
          <a
            href="#top"
            className={s.brandLink}
            aria-label="Folio, back to top"
          >
            <Wordmark height={26} decorative priority />
          </a>
          <nav className={s.desktopNav} aria-label="Landing navigation">
            <SectionLinks />
          </nav>
          <div className={s.navActions}>
            <ThemeToggle compact className={s.themeToggle} />
            <a className={s.signIn} href="/login">
              Sign in <ArrowRight size={14} aria-hidden="true" />
            </a>
            <MobileNav />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className={s.heroSentinel} data-hero-sentinel="" aria-hidden="true" />
        <section
          className={s.hero}
          aria-labelledby="hero-heading"
          data-ambient=""
          data-in-view="true"
        >
          <div className={s.canopy} aria-hidden="true">
            <FilamentCanopy />
          </div>
          <div className={s.heroCopy}>
            <div className={s.heroPrismStage} aria-hidden="true">
              <HeroSpatial3DCanvas className={s.heroPrismCanvas} />
            </div>
            <span className={s.heroAgentBadge}>
              <Sparkles size={13} aria-hidden="true" />
              With Panda, your workspace assistant
            </span>
            <h1 id="hero-heading">
              A calmer space for
              <br />
              <em>your everyday work.</em>
            </h1>
            <p>
              Tasks, notes, habits and reminders in one quiet place. Tell Panda
              what you need in plain words, and undo its changes with one click.
            </p>
            <div className={s.heroActionsRow}>
              <StartAction {...props} />
              <a className={s.heroSecondaryCta} href="#how-it-works">
                See how it works
                <ArrowDown size={14} aria-hidden="true" />
              </a>
            </div>
          </div>
          <div className={s.previewFrame}>
            <WorkspacePreview />
          </div>
        </section>

        <ul className={s.areas} aria-label="In your workspace">
          {areas.map(({ label, icon: Icon }) => (
            <li key={label}>
              <Icon size={18} aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>

        <section
          className={s.section}
          id="how-it-works"
          aria-labelledby="how-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="how-heading">
              <Words text="From a passing thought" />
              <br />
              <em>
                <Words text="to a finished day." offset={4} />
              </em>
            </h2>
            <p>
              Four small steps, and nothing to set up first. Pick one to see
              what it looks like.
            </p>
          </div>
          <WorkflowTour />
        </section>

        <section
          className={s.section}
          id="panda"
          aria-labelledby="panda-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="panda-heading">
              <Words text="Meet Panda," />
              <br />
              <em>
                <Words text="who does the sorting." offset={2} />
              </em>
            </h2>
            <p>
              Ask in your own words. Panda answers with a sentence, a chart or a
              small tool, built from what is really in your workspace.
            </p>
          </div>
          <PandaShowcase />
        </section>

        <section
          className={s.section}
          id="your-day"
          aria-labelledby="day-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="day-heading">
              <Words text="A day with Folio:" />
              <br />
              <em>
                <Words text="helpful, then quiet." offset={4} />
              </em>
            </h2>
            <p>
              Reminders come when you asked for them. Everything else stays out
              of your way.
            </p>
          </div>
          <DayWithFolio />
        </section>

        <section
          className={s.section}
          id="features"
          aria-labelledby="features-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="features-heading">
              <Words text="Everything you keep," />
              <br />
              <em>
                <Words text="kept together." offset={3} />
              </em>
            </h2>
          </div>
          <FeatureGrid />
        </section>

        <section
          className={s.blueprints}
          id="blueprints"
          aria-labelledby="blueprint-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="blueprint-heading">
              <Words text="Turn a process into" />
              <br />
              <em>
                <Words text="a repeatable blueprint." offset={4} />
              </em>
            </h2>
            <p>
              Run a study session, a workout or a release checklist one step at a
              time. Start from a community blueprint, or let Panda write a
              private first draft.
            </p>
            <BlueprintPicker />
            <a className={s.secondary} href="/explore">
              Explore blueprints <ArrowRight size={15} aria-hidden="true" />
            </a>
          </div>
          <div
            className={s.orbitScene}
            aria-hidden="true"
            data-reveal=""
            data-ambient=""
          >
            <i className={s.track} />
            <BlueprintSpatial3DOrbit className={s.orbit3DCanvas} />
            <span className={s.orbitChip}>Capture</span>
            <span className={s.orbitChip}>Organize</span>
            <span className={s.orbitChip}>Run</span>
            <span className={s.orbitChip}>Review</span>
          </div>
        </section>

        <section
          className={s.section}
          id="in-control"
          aria-labelledby="control-heading"
        >
          <div className={s.heading} data-reveal="">
            <div className={s.principlesMark}>
              <BrandMark size={40} />
            </div>
            <h2 id="control-heading">
              <Words text="Your workspace," />
              <br />
              <em>
                <Words text="your say." offset={2} />
              </em>
            </h2>
          </div>
          <div className={s.principles} data-ambient="">
            <article className={s.planetCard} data-reveal="">
              <div className={s.planetOrbit} aria-hidden="true">
                <i className={s.orbitPathA}>
                  <b className={s.orbitNodeA} />
                </i>
                <i className={s.orbitPathB}>
                  <b className={s.orbitNodeB} />
                </i>
              </div>
              <div>
                <h3>
                  Nothing changes
                  <br />
                  behind your back.
                </h3>
                <p>
                  Panda shows each change before it is made, unless you ask it to
                  go ahead. Undo stays ready for 24 hours.
                </p>
              </div>
            </article>
            <article
              className={s.principleCard}
              data-reveal=""
              style={{ "--reveal-delay": "60ms" } as CSSProperties}
            >
              <PrinciplesArt kind="limits" />
              <h3>Some things are off limits.</h3>
              <p>
                Panda can never delete your account or a project, or make a
                blueprint public.
              </p>
            </article>
            <article
              className={s.principleCard}
              data-reveal=""
              style={{ "--reveal-delay": "110ms" } as CSSProperties}
            >
              <PrinciplesArt kind="private" />
              <h3>Private until you share it.</h3>
              <p>
                You choose which projects and habits other people see, and can
                stop sharing at any time.
              </p>
            </article>
          </div>
        </section>

        <section
          className={s.section}
          id="questions"
          aria-labelledby="questions-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="questions-heading">
              <Words text="Good" />{" "}
              <em>
                <Words text="questions." offset={1} />
              </em>
            </h2>
          </div>
          <div className={s.questions} data-reveal="">
            {questions.map(({ question, answer }) => (
              <details key={question} name="folio-questions">
                <summary>
                  <h3>{question}</h3>
                  <Plus size={18} aria-hidden="true" />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section
          className={s.closing}
          aria-labelledby="closing-heading"
          data-ambient=""
        >
          <div className={s.closingFrame} data-reveal="">
            <div className={s.closingPanel}>
              <Wordmark height={26} />
              <h2 id="closing-heading">
                Make room for
                <br />
                <em>your next idea.</em>
              </h2>
              <p>Start with a thought. Give it a home in Folio.</p>
              <StartAction {...props} />
            </div>
          </div>
          <div className={s.returnFlow} aria-hidden="true">
            <FilamentCanopy inverted />
          </div>
        </section>
      </main>

      <footer className={s.footer}>
        <div className={s.footerBody}>
          <div>
            <a href="#top" aria-label="Folio, back to top">
              <Wordmark height={24} decorative />
            </a>
            <p>Your personal and shared workspace.</p>
          </div>
          <nav aria-label="Footer workspace links">
            <strong>Folio</strong>
            <a href="#how-it-works">How it works</a>
            <a href="#panda">Meet Panda</a>
            <a href="#your-day">Your day</a>
            <a href="#features">Features</a>
          </nav>
          <nav aria-label="Footer discovery links">
            <strong>Discover</strong>
            <a href="/explore">Explore blueprints</a>
            <a href="#in-control">Privacy and control</a>
            <a href="#questions">Questions</a>
          </nav>
          <nav aria-label="Footer account links">
            <strong>Account</strong>
            <a href="/login">Sign in</a>
            {props.emailPasswordEnabled && (
              <a href="/register">Create account</a>
            )}
          </nav>
        </div>
        <div className={s.footerBase}>
          <span>Folio</span>
          <a href="#top">
            Back to top <ArrowUp size={14} aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
}
