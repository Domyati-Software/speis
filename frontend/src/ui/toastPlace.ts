import { useRouterState } from "@tanstack/react-router";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTopOverlay } from "./overlay";

const GAP_PX = 8;

/**
 * How far above the lower edge of the screen a toast has to stand to leave free what is there: every
 * visible element with `data-toasts-above`, and the keyboard.
 */
function riseOver(card: HTMLElement) {
  const { bottom } = card.offsetParent?.getBoundingClientRect() ?? { bottom: window.innerHeight };
  const screen = window.visualViewport;
  const tops = [screen ? screen.offsetTop + screen.height : bottom];
  for (const part of document.querySelectorAll<HTMLElement>("[data-toasts-above]")) {
    if (part.offsetHeight === 0 || part.closest("[inert]")) continue;
    // A sheet that still rises counts from where it will stand.
    const { m42 } = new DOMMatrix(getComputedStyle(part).transform);
    tops.push(part.getBoundingClientRect().top - m42);
  }
  return bottom - Math.min(...tops) + GAP_PX;
}

/** Scrolls `part` clear of the toast that lies over it. The toast itself stays where it is. */
export function scrollClearOfToast(part: HTMLElement) {
  const card = document.querySelector<HTMLElement>("[data-toasts] > *");
  if (!card) return;
  part.style.scrollMarginBottom = `${window.innerHeight - card.offsetTop + GAP_PX}px`;
  part.scrollIntoView({ block: "nearest", behavior: "instant" });
}

/**
 * True while the app deals with a tap, a key or a step back, and no longer. So it tells what the
 * person just did from what comes later or by itself.
 */
function usePersonActs() {
  const acts = useRef(false);
  useEffect(() => {
    const act = () => {
      acts.current = true;
      setTimeout(() => {
        acts.current = false;
      });
    };
    const types = ["click", "keydown", "popstate"];
    for (const type of types) window.addEventListener(type, act, true);
    return () => {
      for (const type of types) window.removeEventListener(type, act, true);
    };
  }, []);
  return acts;
}

/**
 * Finds the place for a toast when it appears. After that only the person moves it: a sheet or
 * another overlay that they open or close, a page that they go to, and an action whose toast takes
 * its place. Whatever comes, opens or closes by itself can push it up to keep its own buttons free,
 * but never lets it down, where a button of the page would come to lie under a finger on its way to
 * undo. So a refusal stands where the toast before it stood. While it is `held` it stays anyway.
 *
 * An action that leads to another page goes there in the step that makes its toast. So a page that
 * comes late was the router's `goal` already when the card came on the screen. The person went to
 * any other.
 */
export function useToastPlace(card: RefObject<HTMLElement | null>, id: number, held: boolean) {
  const goal = useRouterState({ select: ({ location }) => location.pathname });
  const page = useRouterState({ select: ({ resolvedLocation }) => resolvedLocation?.pathname });
  const overlay = useTopOverlay();
  const acts = usePersonActs();
  const goalBefore = useRef(goal);
  const [rise, setRise] = useState(0);
  const place = useEffectEvent((anew: boolean) => {
    if (!card.current || held) return;
    const next = riseOver(card.current);
    setRise((rise) => (anew ? next : Math.max(rise, next)));
  });
  // biome-ignore-start lint/correctness/useExhaustiveDependencies: Each says when to look again.
  useLayoutEffect(() => place(acts.current), [id, overlay]);
  useLayoutEffect(() => {
    place(goal !== goalBefore.current);
    goalBefore.current = goal;
  }, [page]);
  // biome-ignore-end lint/correctness/useExhaustiveDependencies: Each says when to look again.
  return `max(${rise}px, calc(104px + env(safe-area-inset-bottom)))`;
}
