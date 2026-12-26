import { useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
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
 * person just did from what comes later or by itself. It listens from the start: the window calls
 * its listeners in the order they came, and `overlay.ts` closes a sheet on Back in one of them.
 */
let acts = false;

/** A pull that closes a sheet says so itself: no click follows it. */
export function personActs() {
  acts = true;
  setTimeout(() => {
    acts = false;
  });
}
if (typeof window !== "undefined") {
  for (const type of ["click", "keydown", "popstate"]) {
    window.addEventListener(type, personActs, true);
  }
}

/** The page that the router goes to, the one that is there, and whether the action that brought the
 * toast chose the goal. */
export type Way = { goal: string; page: string | undefined; own: boolean };

/**
 * Whether the toast may come `down` for what just changed: the way, or else a sheet or the toast.
 *
 * An action that leads to another page goes there in the step that makes its toast. So the first
 * goal a card sees is its `own`, and that page comes by itself, however late. Any other goal is the
 * person's, and from then on so is every page.
 */
export function follow(
  before: Way,
  { goal, page }: Pick<Way, "goal" | "page">,
  acts: boolean,
): Way & { down: boolean } {
  const own = before.own && goal === before.goal;
  const moved = goal !== before.goal || page !== before.page;
  return { goal, page, own, down: moved ? !own : acts };
}

/**
 * Finds the place for a toast when it appears. After that only the person moves it: a sheet or
 * another overlay that they open or close, a page that they go to, and an action whose toast takes
 * its place. Whatever comes, opens or closes by itself can push it up to keep its own buttons free,
 * but never lets it down, where a button of the page would come to lie under a finger on its way to
 * undo. So a refusal stands where the toast before it stood. While it is `held` it stays anyway.
 */
export function useToastPlace(card: RefObject<HTMLElement | null>, id: number, held: boolean) {
  const goal = useRouterState({ select: ({ location }) => location.pathname });
  const page = useRouterState({ select: ({ resolvedLocation }) => resolvedLocation?.pathname });
  const overlay = useTopOverlay();
  const way = useRef<Way>({ goal, page, own: true });
  const [rise, setRise] = useState(0);
  const place = useEffectEvent(() => {
    const { down, ...next } = follow(way.current, { goal, page }, acts);
    way.current = next;
    if (!card.current || held) return;
    const free = riseOver(card.current);
    setRise((rise) => (down ? free : Math.max(rise, free)));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: They say when to look again.
  useLayoutEffect(() => place(), [id, overlay, goal, page]);
  return `max(${rise}px, calc(104px + env(safe-area-inset-bottom)))`;
}
