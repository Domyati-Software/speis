import { useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffectEvent, useLayoutEffect, useState } from "react";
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

/**
 * Finds the place for a toast when it appears, when another page opens, and when a sheet or another
 * overlay opens or closes. Nothing else moves it, so its undo button stays put when the server
 * changes the toast or the page. It also stays while it is `held`: a finger may be on that button.
 */
export function useToastPlace(card: RefObject<HTMLElement | null>, id: number, held: boolean) {
  const page = useRouterState({ select: ({ resolvedLocation }) => resolvedLocation?.pathname });
  const overlay = useTopOverlay();
  const [rise, setRise] = useState(0);
  const place = useEffectEvent(() => {
    if (card.current && !held) setRise(riseOver(card.current));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: These three say when to look again.
  useLayoutEffect(() => place(), [id, page, overlay]);
  return `max(${rise}px, calc(104px + env(safe-area-inset-bottom)))`;
}
