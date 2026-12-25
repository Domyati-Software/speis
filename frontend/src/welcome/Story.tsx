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
 *  header: this scrolls it back out and says how far the page moves. */
function reach(stage: HTMLElement | null, behavior: ScrollBehavior) {
  if (!stage) return 0;
  const hidden = Number.parseFloat(getComputedStyle(stage).top) - stage.getBoundingClientRect().top;
  if (!(hidden > 0)) return 0;
  window.scrollBy({ top: -hidden, behavior });
  return hidden;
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
      const stage = step.querySelector<HTMLElement>(".story-stage");
      if (step.getClientRects().length > 0) {
        // A phone shows the step as one block. A link into its demo goes to that part.
        (stage?.contains(target) ? target : step).scrollIntoView();
      } else {
        // On a wide screen the step has no box of its own: its row sits in the list, its demo
        // beside it. Both have to be on the screen.
        list.current?.scrollIntoView();
        step.querySelector(".story-copy")?.scrollIntoView({ block: "nearest" });
        reach(stage, "instant");
      }
      if (target === step) step.querySelector("button")?.focus({ preventScroll: true });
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
    window.addEventListener("hashchange", moved);
    return () => {
      clearTimeout(first);
      document.removeEventListener("click", again);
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
  const stage = useRef<HTMLDivElement>(null);
  const taught = useRef<HTMLDivElement>(null);
  const { lesson, icon, old } = steps[id];

  function choose({ currentTarget }: MouseEvent<HTMLButtonElement>) {
    const before = currentTarget.getBoundingClientRect().top;
    flushSync(() => show(id));
    // On a phone a taller step above may just have closed. The heading stays under the finger.
    const moved = currentTarget.getBoundingClientRect().top - before;
    if (moved) window.scrollBy({ top: moved, behavior: "instant" });
    const { bottom } = currentTarget.getBoundingClientRect();
    const down = reach(stage.current, lively() ? "smooth" : "instant");
    // The heading leaves the screen with the scroll. The focus goes to what is shown instead.
    if (bottom + down > window.innerHeight) taught.current?.focus({ preventScroll: true });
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
    <li className="story-step" id={id} data-open={active || undefined} data-lesson={lesson}>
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
      <div id={`${id}-demo`} className="story-stage" ref={stage}>
        <div className="story-lesson" ref={taught} tabIndex={-1}>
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
