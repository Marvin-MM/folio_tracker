import { Fragment, type CSSProperties } from "react";
import {
  ArrowRight,
  ArrowUp,
  Bell,
  CalendarCheck2,
  CheckSquare2,
  FolderKanban,
  ListChecks,
  NotebookPen,
  Orbit,
  Sparkles,
} from "lucide-react";
import { BrandLogo, BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";
import { BlueprintPicker } from "./blueprint-picker";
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
  { label: "Panda AI", icon: Sparkles },
  { label: "Reminders", icon: Bell },
  { label: "Habits", icon: CalendarCheck2 },
  { label: "Projects", icon: FolderKanban },
  { label: "Blueprints", icon: ListChecks },
];

const examples = [
  {
    title: "A calmer Monday",
    type: "Personal planning",
    body: "Tell Panda your morning plan in one sentence — capture tasks, adjust due dates, and attach reminders without jumping between screens.",
    icon: CalendarCheck2,
  },
  {
    title: "A shared launch",
    type: "Agentic team projects",
    body: "Spin up a project with nested launch tasks, kickoff notes, and reminders in a single prompt — or revise them inline with 1-click Undo.",
    icon: FolderKanban,
  },
  {
    title: "An evening ritual",
    type: "Habits & circle",
    body: "Check in with Panda in plain English, keep rest days in your calendar, and share progress with an accountability partner.",
    icon: Orbit,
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
            <span className={s.heroAgentBadge}>
              <Sparkles size={13} aria-hidden="true" />
              Agent-native workspace · Powered by Panda
            </span>
            <h1 id="hero-heading">
              A calmer agentic space for
              <br />
              <em>your everyday work.</em>
            </h1>
            <p>
              Organize tasks, notes, habits, and blueprints in one quiet
              workspace —
              <br className={s.desktopBreak} /> with Panda ready to plan, edit,
              chart, and act across everything with 1-click Undo.
            </p>
            <div className={s.heroActionsRow}>
              <StartAction {...props} />
              <a className={s.heroSecondaryCta} href="#panda">
                <Sparkles size={14} aria-hidden="true" />
                See Panda in action
              </a>
            </div>
            <div className={s.heroPrismStage} aria-hidden="true">
              <HeroSpatial3DCanvas className={s.heroPrismCanvas} />
            </div>
          </div>
          <div className={s.beam} aria-hidden="true">
            <i />
          </div>
          <div className={s.previewFrame}>
            <WorkspacePreview />
          </div>
        </section>

        <div
          className={s.areasMarquee}
          aria-label="In your workspace"
          data-ambient=""
        >
          <div className={s.areasTrack}>
            <ul className={s.areas}>
              {areas.map(({ label, icon: Icon }) => (
                <li key={label}>
                  <Icon size={18} aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ul>
            <ul className={s.areasDuplicate} aria-hidden="true">
              {areas.map(({ label, icon: Icon }) => (
                <li key={`dup-${label}`}>
                  <Icon size={18} aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ul>
          </div>
        </div>

        <section
          className={s.section}
          id="workspace"
          aria-labelledby="workspace-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="workspace-heading">
              <Words text="What is" />{" "}
              <em>
                <Words text="Folio?" offset={2} />
              </em>
            </h2>
            <p>
              A home for the things you mean to do, the ideas you want to keep,
              and the routines you’re building along the way.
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
            <span className={s.pandaSectionTag}>
              <Sparkles size={13} aria-hidden="true" />
              Panda · Workspace Assistant · ⌘J
            </span>
            <h2 id="panda-heading">
              <Words text="Meet Panda," />
              <br />
              <em>
                <Words text="your calm workspace agent." offset={2} />
              </em>
            </h2>
            <p>
              Log habits in plain English, chart real workspace trends, draft
              private blueprints, and bundle tasks with reminders — in Review
              Mode or Full Access Auto Mode with 1-click Undo.
            </p>
          </div>
          <PandaShowcase />
        </section>

        <section
          className={s.section}
          id="capabilities"
          aria-labelledby="features-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="features-heading">
              <Words text="What can Folio" />
              <br />
              <em>
                <Words text="do for you?" offset={3} />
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
            <BlueprintPicker />
            <h2 id="blueprint-heading">
              <Words text="Turn a process into" />
              <br />
              <em>
                <Words text="a repeatable blueprint." offset={4} />
              </em>
            </h2>
            <p>
              Run a study session, a workout, or a release checklist one step at
              a time. Start with a blueprint from the community.
            </p>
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
          id="principles"
          aria-labelledby="principles-heading"
        >
          <div className={s.heading} data-reveal="">
            <div className={s.principlesMark}>
              <BrandMark size={40} />
            </div>
            <h2 id="principles-heading">
              <Words text="What makes" />
              <br />
              <em>
                <Words text="Folio different?" offset={2} />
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
                  Progress at
                  <br />
                  your own pace.
                </h3>
                <p>
                  See the days you’ve lived, keep rest days in view, and build a
                  routine you can return to.
                </p>
              </div>
            </article>
            <article
              className={s.principleCard}
              data-reveal=""
              style={{ "--reveal-delay": "60ms" } as CSSProperties}
            >
              <PrinciplesArt kind="private" />
              <h3>Share on your terms.</h3>
              <p>Choose which projects and habits other people can see.</p>
            </article>
            <article
              className={s.principleCard}
              data-reveal=""
              style={{ "--reveal-delay": "110ms" } as CSSProperties}
            >
              <PrinciplesArt kind="connected" />
              <h3>From plan to practice.</h3>
              <p>
                Link a blueprint to a habit and let a finished run record your
                check-in.
              </p>
            </article>
          </div>
        </section>

        <section
          className={s.section}
          id="examples"
          aria-labelledby="examples-heading"
        >
          <div className={s.heading} data-reveal="">
            <h2 id="examples-heading">
              <Words text="A day with" />{" "}
              <em>
                <Words text="Folio." offset={3} />
              </em>
            </h2>
            <p>Three ways to put your workspace to use.</p>
          </div>
          <div className={s.exampleGrid}>
            {examples.map(({ title, type, body, icon: Icon }, idx) => (
              <article
                key={title}
                data-reveal=""
                style={{ "--reveal-delay": `${idx * 65}ms` } as CSSProperties}
              >
                <Icon size={22} aria-hidden="true" />
                <h3>{title}</h3>
                <p>{body}</p>
                <small>{type}</small>
              </article>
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
            <strong>Workspace</strong>
            <a href="#workspace">Overview</a>
            <a href="#panda">Meet Panda</a>
            <a href="#capabilities">Features</a>
            <a href="#principles">About Folio</a>
          </nav>
          <nav aria-label="Footer discovery links">
            <strong>Discover</strong>
            <a href="/explore">Explore blueprints</a>
            <a href="#examples">Everyday uses</a>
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
