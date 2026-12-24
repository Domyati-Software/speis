import { type RefObject, useEffect, useRef, useState } from "react";

/** False without a browser, and for anyone who asked their device for less motion. */
export function lively() {
  return (
    typeof IntersectionObserver !== "undefined" &&
    typeof matchMedia === "function" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Marks each match under the root with `data-seen` once it scrolls into view, so CSS can play its
 * entrance a single time. The root gets `data-motion` first: CSS hides only what this will reveal.
 * A match already on screen is marked `data-seen="start"` and keeps still.
 */
export function useSeen(root: RefObject<HTMLElement | null>, selector: string) {
  useEffect(() => {
    const element = root.current;
    if (!element || !lively()) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          target.setAttribute("data-seen", "");
          watcher.unobserve(target);
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    for (const target of element.querySelectorAll(selector)) {
      if (target.getBoundingClientRect().top < window.innerHeight) {
        target.setAttribute("data-seen", "start");
      } else watcher.observe(target);
    }
    element.setAttribute("data-motion", "");
    return () => watcher.disconnect();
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
