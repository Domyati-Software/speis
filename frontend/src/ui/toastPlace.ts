import { useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffectEvent, useLayoutEffect, useState } from "react";

const GAP_PX = 8;

/**
 * How far above the lower edge of the screen a toast has to stand to leave free what is there: the
 * last visible element with `data-toasts-above`, or the keyboard.
 */
function riseOver(card: HTMLElement) {
  const { bottom } = card.offsetParent?.getBoundingClientRect() ?? { bottom: window.innerHeight };
  const below = [...document.querySelectorAll<HTMLElement>("[data-toasts-above]")].findLast(
    (element) => element.offsetHeight > 0 && !element.closest("[inert]"),
  );
  const screen = window.visualViewport;
  const tops = [screen ? screen.offsetTop + screen.height : bottom];
  if (below) {
    // A sheet that still rises counts from where it will stand.
    const { m42 } = new DOMMatrix(getComputedStyle(below).transform);
    tops.push(below.getBoundingClientRect().top - m42);
  }
  return bottom - Math.min(...tops) + GAP_PX;
}

/**
 * Finds the place for a toast when it appears and when another page opens, and keeps it in between.
 * So nothing the server answers, and no sheet that opens, closes or changes, moves its undo button.
 * It also stays while it is `held`, because a finger may be on that button.
 */
export function useToastPlace(card: RefObject<HTMLElement | null>, id: number, held: boolean) {
  const page = useRouterState({ select: ({ resolvedLocation }) => resolvedLocation?.pathname });
  const [rise, setRise] = useState(0);
  const place = useEffectEvent(() => {
    if (card.current && !held) setRise(riseOver(card.current));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: These two say when to look again.
  useLayoutEffect(() => place(), [id, page]);
  return `max(${rise}px, calc(104px + env(safe-area-inset-bottom)))`;
}
