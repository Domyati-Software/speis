import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

type StepId = "ereceipts" | "problem" | "shopping" | "assistant" | "recipes";

/** What a step can teach about Speis. */
const lessons = {
  learn: "people",
  dates: "calendar",
  restock: "basket",
  bots: "sparkle",
  cook: "pot",
} as const;

const Steps = createContext<{ open: StepId; show: (id: StepId) => void }>({
  open: "ereceipts",
  show: () => {},
});

/**
 * Five steps in a list. The open one shows what it teaches and its demo: beside the list on a wide
 * screen, where every demo keeps its place so that picking a step moves nothing, and under its own
 * heading on a phone. All demos stay mounted, so what a visitor did in one still counts in the
 * next. A link into a closed step opens it first.
 */
export function Story({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<StepId>("ereceipts");
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    /** Opens the step around a link's target. Returns the target if it is in the story. */
    function reveal(hash: string) {
      const target = hash.length > 1 ? document.getElementById(hash.slice(1)) : null;
      const step = target?.closest<HTMLElement>(".story-step");
      if (!target || !step || !list.current?.contains(step)) return null;
      flushSync(() => setOpen(step.id as StepId));
      return { target, step };
    }
    function go(hash: string) {
      const found = reveal(hash);
      if (!found) return;
      const { target, step } = found;
      if (target !== step) {
        target.scrollIntoView();
        return;
      }
      // On a wide screen the step has no box of its own: its two halves sit in the list's grid.
      (step.getClientRects().length > 0 ? step : list.current)?.scrollIntoView();
      step.querySelector<HTMLElement>("h3 button")?.focus({ preventScroll: true });
    }
    function follow(event: MouseEvent) {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey) return;
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href^="#"]');
      // The browser jumps right after this. By then the target has to be on the page. The same
      // link twice changes no hash, so the scroll cannot wait for that event.
      if (link && reveal(link.hash)) setTimeout(() => go(link.hash));
    }
    const moved = () => go(location.hash);
    // React cannot flush a change while it is still mounting this.
    const first = setTimeout(moved);
    document.addEventListener("click", follow);
    window.addEventListener("hashchange", moved);
    return () => {
      clearTimeout(first);
      document.removeEventListener("click", follow);
      window.removeEventListener("hashchange", moved);
    };
  }, []);

  return (
    <Steps value={{ open, show: setOpen }}>
      <ol className="story-list" ref={list}>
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
  teaches,
  children,
}: {
  id: StepId;
  when: string;
  title: ReactNode;
  body: string;
  /** Stands in the row, under the story sentence. */
  extra?: ReactNode;
  /** The one thing about Speis this step shows. */
  teaches: keyof typeof lessons;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { open, show } = useContext(Steps);
  const active = open === id;
  const button = useRef<HTMLButtonElement>(null);

  function choose() {
    const before = button.current?.getBoundingClientRect().top ?? 0;
    flushSync(() => show(id));
    // On a phone a taller step above may just have closed. The heading stays under the finger.
    const after = button.current?.getBoundingClientRect().top ?? 0;
    if (after !== before) window.scrollBy({ top: after - before, behavior: "instant" });
  }

  return (
    <li className="story-step" id={id} data-open={active || undefined} data-lesson={teaches}>
      <div className="story-copy">
        <span className="feature-label">{when}</span>
        <h3>
          <button
            type="button"
            ref={button}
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
          <Icon name={lessons[teaches]} size={18} />
          {t(`landing.swap.${teaches}New`)}
        </p>
      </div>
      <div id={`${id}-demo`} className="story-stage">
        <div className="story-lesson">
          {teaches === "bots" && (
            <span className="swap-bots">
              {(["gemini", "chatgpt", "claude"] as const).map((bot) => (
                <img
                  key={bot}
                  src={`/assistant-icons/${bot}.svg`}
                  alt=""
                  width="34"
                  height="34"
                  loading="lazy"
                />
              ))}
            </span>
          )}
          <div>
            {teaches !== "bots" && teaches !== "cook" && (
              <p className="swap-old">
                <span className="swap-tag">{t("landing.swap.elsewhere")}</span>{" "}
                {t(`landing.swap.${teaches}Old`)}
              </p>
            )}
            <strong className="story-teaches">{t(`landing.swap.${teaches}New`)}</strong>
            <p className="story-why">{t(`landing.swap.${teaches}Body`)}</p>
          </div>
        </div>
        {children}
      </div>
    </li>
  );
}
