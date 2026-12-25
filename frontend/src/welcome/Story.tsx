import { useNavigate } from "@tanstack/react-router";
import {
  Children,
  type CSSProperties,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { Elsewhere } from "./Swap";
import { lively } from "./useSeen";

/** The steps of the story and the one thing each teaches about Speis. `old` is the chore it
 *  replaces, for the lessons other apps were checked against. */
const steps = {
  ereceipts: { lesson: "learn", icon: "people", old: "landing.swap.learnOld" },
  problem: { lesson: "dates", icon: "calendar", old: "landing.swap.datesOld" },
  shopping: { lesson: "restock", icon: "basket", old: "landing.swap.restockOld" },
  assistant: { lesson: "bots", icon: "sparkle", old: null },
  recipes: { lesson: "cook", icon: "pot", old: null },
  check: { lesson: "sync", icon: "fridgeCheck", old: null },
} as const;
type StepId = keyof typeof steps;
const isStep = (id: string): id is StepId => id in steps;

const Steps = createContext<{ open: StepId; show: (id: StepId) => void }>({
  open: "ereceipts",
  show: () => {},
});

/** Beside the list a demo follows the page down. Where the list ends it is pushed up under the
 *  header: this scrolls it back out. `focus` puts the focus on the step's heading, or on its
 *  lesson when that scroll takes the heading off the screen. */
function reach(step: HTMLElement | null, behavior: ScrollBehavior, focus: boolean) {
  const stage = step?.querySelector<HTMLElement>(".story-stage");
  const heading = step?.querySelector<HTMLElement>("h3 button");
  if (!stage || !heading) return;
  const up = Number.parseFloat(getComputedStyle(stage).top) - stage.getBoundingClientRect().top;
  const pushed = up > 0;
  const leaves = pushed && heading.getBoundingClientRect().bottom + up > window.innerHeight;
  const shown = leaves ? stage.querySelector<HTMLElement>(".story-lesson") : heading;
  if (focus) shown?.focus({ preventScroll: true });
  if (pushed) window.scrollBy({ top: -up, behavior });
}

const stageOf = (node: EventTarget | null) =>
  node instanceof Element ? node.closest<HTMLElement>(".story-stage") : null;

/** A demo taller than the window follows the page with its lower part off the screen, and no
 *  scrolling brings a control there into view. This moves the demo up until the control that
 *  took the keyboard's focus shows. */
function showFocused({ target }: FocusEvent) {
  const stage = stageOf(target);
  if (!stage || !(target instanceof Element)) return;
  stage.style.top = "";
  const { position, top } = getComputedStyle(stage);
  if (position !== "sticky" || !target.matches(":focus-visible")) return;
  const below = target.getBoundingClientRect().bottom + 16 - window.innerHeight;
  if (below > 0) stage.style.top = `${Number.parseFloat(top) - below}px`;
  // Where the list ends the demo moves with the page again, and scrolling does reach it.
  target.scrollIntoView({ block: "nearest" });
}

/** The demo goes back to its place once the focus is out of it. */
function settle({ target, relatedTarget }: FocusEvent) {
  const stage = stageOf(target);
  if (stage && stage !== stageOf(relatedTarget)) stage.style.top = "";
}

/**
 * The steps of the story in a list. The open one shows what it teaches and its demo: beside the
 * list on a wide screen, where every demo keeps its place so that picking a step moves nothing,
 * and under its own heading on a phone. All demos stay mounted, so what a visitor did in one
 * still counts in the next. A link into a closed step opens it first.
 */
export function Story({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<StepId>("ereceipts");
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    function go(hash: string) {
      const target = hash.length > 1 ? document.getElementById(hash.slice(1)) : null;
      const step = target?.closest<HTMLElement>(".story-step");
      if (!target || !step || !isStep(step.id)) return;
      const id = step.id;
      flushSync(() => setOpen(id));
      if (step.getClientRects().length > 0) {
        // A phone shows the step as one block. A link into its demo goes to that part.
        const inDemo = step.querySelector(".story-stage")?.contains(target);
        (inDemo ? target : step).scrollIntoView();
      } else {
        // On a wide screen the step has no box of its own: its row sits in the list, its demo
        // beside it. Both have to be on the screen.
        list.current?.scrollIntoView();
        step.querySelector(".story-copy")?.scrollIntoView({ block: "nearest" });
      }
      reach(step, "instant", target === step);
    }
    const moved = () => go(location.hash);
    /** The same link twice changes no hash, so no event follows. */
    function again(event: globalThis.MouseEvent) {
      if (event.defaultPrevented || event.button) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link =
        event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#"]');
      // After the browser's own jump, which would drop the focus.
      if (link && link.hash === location.hash) setTimeout(moved);
    }
    // React cannot flush a change while it is still mounting this.
    const first = setTimeout(moved);
    document.addEventListener("click", again);
    document.addEventListener("focusin", showFocused);
    document.addEventListener("focusout", settle);
    window.addEventListener("hashchange", moved);
    return () => {
      clearTimeout(first);
      document.removeEventListener("click", again);
      document.removeEventListener("focusin", showFocused);
      document.removeEventListener("focusout", settle);
      window.removeEventListener("hashchange", moved);
    };
  }, []);

  return (
    <Steps value={{ open, show: setOpen }}>
      <ol
        className="story-list"
        ref={list}
        style={{ "--steps": Children.count(children) } as CSSProperties}
      >
        {children}
      </ol>
    </Steps>
  );
}

export function StoryStep({
  id,
  when,
  title,
  body,
  extra,
  art,
  children,
}: {
  id: StepId;
  when: string;
  title: ReactNode;
  body: string;
  /** Stands in the row, under the story sentence. */
  extra?: ReactNode;
  /** Stands beside the lesson. */
  art?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { open, show } = useContext(Steps);
  const active = open === id;
  const step = useRef<HTMLLIElement>(null);
  const { lesson, icon, old } = steps[id];

  function choose({ currentTarget }: MouseEvent<HTMLButtonElement>) {
    const before = currentTarget.getBoundingClientRect().top;
    flushSync(() => show(id));
    // On a phone a taller step above may just have closed. The heading stays under the finger.
    const moved = currentTarget.getBoundingClientRect().top - before;
    if (moved) window.scrollBy({ top: moved, behavior: "instant" });
    reach(step.current, lively() ? "smooth" : "instant", true);
    // The address names the open step, so Back returns to it. The page stays where it is.
    void navigate({
      to: ".",
      search: true,
      hash: id,
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  }

  return (
    <li
      className="story-step"
      id={id}
      ref={step}
      data-open={active || undefined}
      data-lesson={lesson}
    >
      <div className="story-copy">
        <span className="feature-label">{when}</span>
        <h3>
          <button
            type="button"
            aria-expanded={active}
            aria-controls={`${id}-demo`}
            onClick={choose}
          >
            {title}
          </button>
        </h3>
        <p className="story-body">{body}</p>
        {extra}
        <p className="story-hint">
          <Icon name={icon} size={18} />
          {t(`landing.swap.${lesson}New`)}
        </p>
      </div>
      <div id={`${id}-demo`} className="story-stage">
        <div className="story-lesson" tabIndex={-1}>
          {art}
          <div>
            {old && <Elsewhere chore={t(old)} />}
            <strong className="story-teaches">{t(`landing.swap.${lesson}New`)}</strong>
            <p className="story-why">{t(`landing.swap.${lesson}Body`)}</p>
          </div>
        </div>
        {children}
      </div>
    </li>
  );
}
