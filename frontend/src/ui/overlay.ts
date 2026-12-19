import { useEffect, useRef } from "react";

export type CloseOverlay = (() => void) | (() => boolean);

type Entry = {
  id: number;
  close: () => boolean;
};

const MARKER = "__speisOverlay";
const stack: Entry[] = [];
let nextId = 1;
let historyGuarded = false;
let ignoringPop = false;
let cleanupScheduled = false;

function hasMarker(state: unknown): boolean {
  return typeof state === "object" && state !== null && MARKER in state;
}

function pushGuard() {
  if (historyGuarded || typeof window === "undefined") return;
  try {
    const base =
      typeof window.history.state === "object" && window.history.state !== null
        ? window.history.state
        : {};
    window.history.pushState({ ...base, [MARKER]: true }, "");
    historyGuarded = true;
  } catch {
    // Some embedded contexts restrict pushState; Escape handling still works.
  }
}

function scheduleGuardCleanup() {
  if (cleanupScheduled || typeof window === "undefined") return;
  cleanupScheduled = true;
  queueMicrotask(() => {
    cleanupScheduled = false;
    if (stack.length > 0 || !historyGuarded) return;
    historyGuarded = false;
    if (hasMarker(window.history.state)) {
      ignoringPop = true;
      window.history.back();
    }
  });
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  event.preventDefault();
  top.close();
}

function onPopState() {
  if (ignoringPop) {
    ignoringPop = false;
    return;
  }
  if (!historyGuarded) return;
  historyGuarded = false;
  const top = stack[stack.length - 1];
  if (!top) return;
  // Remove before closing so its unmount does not trigger history.back().
  stack.pop();
  if (!top.close()) stack.push(top);
  if (stack.length > 0) pushGuard();
}

let listening = false;
function ensureListeners() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("popstate", onPopState);
}

/**
 * Registers a modal sheet or full-screen overlay in the shared LIFO stack.
 * Only the topmost overlay closes on Escape or browser Back, so stacked overlays
 * unwind one at a time instead of closing together or leaving the route.
 * Return false to keep the overlay open when the user cancels dismissal.
 */
export function useOverlay(onClose: CloseOverlay, active = true) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    ensureListeners();
    const entry: Entry = {
      id: nextId++,
      close: () => closeRef.current() !== false,
    };
    stack.push(entry);
    pushGuard();
    return () => {
      const idx = stack.indexOf(entry);
      if (idx !== -1) stack.splice(idx, 1);
      if (stack.length === 0) scheduleGuardCleanup();
    };
  }, [active]);
}
