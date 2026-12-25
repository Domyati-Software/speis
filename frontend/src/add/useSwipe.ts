import { type TouchEvent, useRef } from "react";

/** Far enough, and flat enough, that it is no tap and no scroll. */
const DISTANCE = 56;
const FLATNESS = 1.5;
/** A swipe from the edge of the screen is the phone's own gesture for going back. */
const EDGE = 24;

/** Handlers for a horizontal swipe with one finger over a page that scrolls up and down. */
export function useSwipe(onSwipe: (direction: "left" | "right") => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: ({ touches }: TouchEvent) => {
      const [touch, second] = [touches[0], touches[1]];
      const inside =
        touch && !second && touch.clientX > EDGE && touch.clientX < window.innerWidth - EDGE;
      start.current = inside ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchEnd: ({ changedTouches }: TouchEvent) => {
      const from = start.current;
      const touch = changedTouches[0];
      start.current = null;
      if (!from || !touch) return;
      const across = touch.clientX - from.x;
      const down = touch.clientY - from.y;
      if (Math.abs(across) < DISTANCE || Math.abs(across) < Math.abs(down) * FLATNESS) return;
      onSwipe(across < 0 ? "left" : "right");
    },
  };
}
