import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";
import { haptic } from "./haptics";

const HOLD_MS = 500;
/** How far a pointer may travel and still count as held. A swipe starts at the same distance. */
export const SLOP = 8;
/** Keeps iOS from opening a link preview or selecting text under a held finger. */
export const HOLDABLE = "select-none [-webkit-touch-callout:none]";

/**
 * Holding a pointer still for half a second, or the context menu (right click, Android's own
 * long press, the menu key), runs `onLongPress`. The click that follows a hold is swallowed so
 * a link under the finger does not open. With `null` the handlers do nothing.
 */
export function useLongPress(onLongPress: (() => void) | null) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  /** A hold ran and its click is still to come. */
  const fired = useRef(false);
  /** When the timer last ran, so the context menu the same hold opens does not run it again. */
  const firedAt = useRef(0);

  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const fire = () => {
    if (!onLongPress) return;
    cancel();
    fired.current = true;
    firedAt.current = Date.now();
    haptic("confirm");
    onLongPress();
  };

  return {
    onPointerDown(event: PointerEvent) {
      fired.current = false;
      if (event.button !== 0 || !onLongPress) return;
      start.current = { x: event.clientX, y: event.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(fire, HOLD_MS);
    },
    onPointerMove(event: PointerEvent) {
      const from = start.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu(event: MouseEvent) {
      if (!onLongPress) return;
      event.preventDefault();
      if (Date.now() - firedAt.current > 1000) fire();
    },
    onClickCapture(event: MouseEvent) {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * For a row that is a link, where a held finger is a slow tap and has to stay one: only a right
 * click or the menu key runs `open`. Use it as `onContextMenu`.
 */
export function rightClick(open: () => void) {
  return (event: MouseEvent) => {
    event.preventDefault();
    if ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch") return;
    open();
  };
}
