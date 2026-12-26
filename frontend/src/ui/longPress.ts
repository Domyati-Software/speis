import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";
import { haptic } from "./haptics";

const HOLD_MS = 500;
/** How far a pointer may travel and still count as held. A swipe starts at the same distance. */
export const SLOP = 8;
/** Keeps iOS from opening a link preview or selecting text under a held finger. */
export const HOLDABLE = "select-none [-webkit-touch-callout:none]";

/** A finger, pen or mouse button that is down, and what it went down on. */
type Held = { pointer: number; kind: string; on: EventTarget };

/**
 * What the hold opened can lie under the finger by now, and the lift would press it. So the rest of
 * this touch does nothing anywhere: not its moves, not its lift, not the context menu that some
 * browsers add. Another pointer and the keys work meanwhile, and the next touch is a new one.
 */
function dropRest({ pointer, kind, on }: Held) {
  const rest = new AbortController();
  const listening = { capture: true, signal: rest.signal };
  let lifted = false;
  const drop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  // A finger's lift arrives where it went down. Prevented there, it brings no click at all.
  on.addEventListener("touchend", (event) => event.preventDefault(), {
    passive: false,
    signal: rest.signal,
  });
  window.addEventListener("contextmenu", drop, listening);
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId === pointer) event.stopPropagation();
    },
    listening,
  );
  // The click of a mouse follows its lift at once, or never comes. A browser that does not say whose
  // click it is may mean this one.
  window.addEventListener(
    "click",
    (event) => {
      const by = (event as Partial<globalThis.PointerEvent>).pointerId ?? pointer;
      if (!lifted && by === pointer) drop(event);
    },
    listening,
  );
  const lift = (event: globalThis.PointerEvent) => {
    if (event.pointerId === pointer) window.setTimeout(() => (lifted = true));
  };
  window.addEventListener("pointerup", lift, listening);
  window.addEventListener("pointercancel", lift, listening);
  // A second first finger means that the one before is gone, even if nobody saw it lift. A mouse or
  // a pen says nothing about a finger.
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event.isPrimary && (lifted || event.pointerType === kind)) rest.abort();
    },
    listening,
  );
  window.addEventListener("keydown", () => lifted && rest.abort(), listening);
}

/**
 * Holding a pointer still for half a second, or the context menu (right click, Android's own
 * long press, the menu key), runs `onLongPress`. Nothing else comes of that touch: neither a link
 * under the finger nor what `onLongPress` opened takes its lift. With `null` the handlers do
 * nothing.
 */
export function useLongPress(onLongPress: (() => void) | null) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef<Held | null>(null);

  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  };
  /** Whether the event is of the pointer that is held here. Another one changes nothing about it. */
  const own = (event: PointerEvent) => held.current?.pointer === event.pointerId;
  const release = () => {
    cancel();
    held.current = null;
  };
  const end = (event: PointerEvent) => {
    if (own(event)) release();
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const fire = () => {
    if (!onLongPress) return;
    if (held.current) dropRest(held.current);
    release();
    haptic("confirm");
    onLongPress();
  };

  return {
    onPointerDown(event: PointerEvent) {
      if (!event.isPrimary || !onLongPress) return;
      const kind = event.pointerType;
      if (held.current && held.current.kind !== kind) return;
      held.current = { pointer: event.pointerId, kind, on: event.target };
      if (event.button !== 0) return;
      start.current = { x: event.clientX, y: event.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(fire, HOLD_MS);
    },
    onPointerMove(event: PointerEvent) {
      const from = start.current;
      if (!from || !own(event)) return;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP) cancel();
    },
    onPointerUp: end,
    onPointerCancel: end,
    onPointerLeave: end,
    onContextMenu(event: MouseEvent) {
      if (!onLongPress) return;
      event.preventDefault();
      fire();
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
