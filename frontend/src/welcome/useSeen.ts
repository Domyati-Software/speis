import { type RefObject, useEffect, useRef, useState } from "react";

/** False without a browser, and for anyone who asked their device for less motion. */
export function lively() {
  return (
    typeof IntersectionObserver !== "undefined" &&
    typeof matchMedia === "function" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Longer than any entrance takes, staggered ones included. */
const SETTLED = 3000;

/**
 * Marks each match under the root with `data-seen` once it scrolls into view, so CSS can play its
 * entrance a single time. The root gets `data-reveal` first: CSS hides only what this will reveal.
 * A match already on screen is marked `data-seen="start"` and keeps still. So is one that takes the
 * keyboard focus before it has scrolled far enough: nobody should tab into a block they cannot see.
 * Once an entrance is over the match becomes `"start"` too, or a turned phone or a printout, which
 * swap one entrance for another, would play it again.
 */
export function useSeen(root: RefObject<HTMLElement | null>, selector: string) {
  useEffect(() => {
    const element = root.current;
    if (!element || !lively()) return;
    const timers = new Set<number>();
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          target.setAttribute("data-seen", "");
          watcher.unobserve(target);
          const timer = window.setTimeout(() => {
            timers.delete(timer);
            target.setAttribute("data-seen", "start");
          }, SETTLED);
          timers.add(timer);
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    for (const target of element.querySelectorAll(selector)) {
      if (target.hasAttribute("data-seen")) continue;
      if (target.getBoundingClientRect().top < window.innerHeight) {
        target.setAttribute("data-seen", "start");
      } else watcher.observe(target);
    }
    const focused = ({ target }: FocusEvent) => {
      const block = target instanceof Element && target.closest(selector);
      if (!block || block.hasAttribute("data-seen")) return;
      block.setAttribute("data-seen", "start");
      watcher.unobserve(block);
    };
    element.addEventListener("focusin", focused);
    element.setAttribute("data-reveal", "");
    return () => {
      watcher.disconnect();
      element.removeEventListener("focusin", focused);
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [root, selector]);
}

/**
 * Marks each match under the root with `data-away` while it is off screen, so CSS can pause the
 * loops inside it. A loop nobody sees still costs battery, and every one that runs slows the rest.
 */
export function useAway(root: RefObject<HTMLElement | null>, selector: string) {
  useEffect(() => {
    const element = root.current;
    if (!element || !lively()) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          target.toggleAttribute("data-away", !isIntersecting);
        }
      },
      { rootMargin: "120px 0px" },
    );
    for (const target of element.querySelectorAll(selector)) watcher.observe(target);
    return () => watcher.disconnect();
  }, [root, selector]);
}

/** Counts from one up to the target when the element comes fully into view. Until then, and with
 * less motion, it shows the target. */
export function useCountUp<T extends HTMLElement>(target: number) {
  const ref = useRef<T>(null);
  const [value, setValue] = useState(target);
  useEffect(() => {
    const element = ref.current;
    if (!element || target <= 1 || !lively()) return;
    let timer = 0;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        watcher.disconnect();
        let count = 1;
        setValue(count);
        timer = window.setInterval(() => {
          count += 1;
          setValue(count);
          if (count >= target) window.clearInterval(timer);
        }, 80);
      },
      { threshold: 1 },
    );
    watcher.observe(element);
    return () => {
      watcher.disconnect();
      window.clearInterval(timer);
    };
  }, [target]);
  return [ref, value] as const;
}
