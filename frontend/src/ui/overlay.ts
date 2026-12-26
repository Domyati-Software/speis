import { useEffect, useRef, useSyncExternalStore } from "react";

export type CloseOverlay = (() => void) | (() => boolean);

type Entry = {
  id: number;
  close: () => boolean;
  history: boolean;
};

const MARKER = "__speisOverlay";
const stack: Entry[] = [];
const listeners = new Set<() => void>();
let nextId = 1;
let historyGuarded = false;
let ignoringPop = false;
let cleanupScheduled = false;
/** Steps that wait until no overlay has a history entry. */
const waiting: (() => void)[] = [];

function stackChanged() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Which sheet or full-screen overlay is on top. It changes once that one is on the page or gone. */
export function useTopOverlay() {
  const top = () => stack.at(-1)?.id ?? null;
  return useSyncExternalStore(subscribe, top, top);
}

function hasHistoryEntry(): boolean {
  return stack.some((entry) => entry.history);
}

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

/** Runs `leave` once the overlays that close now have given their history entry back. Before that,
 * a step back would take their entry and stay on the page. */
export function afterOverlays(leave: () => void) {
  waiting.push(leave);
  leaveIfClear();
}

function leaveIfClear() {
  if (historyGuarded || ignoringPop) return;
  for (const leave of waiting.splice(0)) leave();
}

function scheduleGuardCleanup() {
  if (cleanupScheduled || typeof window === "undefined") return;
  cleanupScheduled = true;
  queueMicrotask(() => {
    cleanupScheduled = false;
    if (hasHistoryEntry() || !historyGuarded) return;
    historyGuarded = false;
    if (hasMarker(window.history.state)) {
      ignoringPop = true;
      window.history.back();
    }
    leaveIfClear();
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
    leaveIfClear();
    return;
  }
  if (!historyGuarded) return;
  historyGuarded = false;
  const top = stack[stack.length - 1];
  if (!top?.history) {
    if (hasHistoryEntry()) pushGuard();
    return;
  }
  // Remove before closing so its unmount does not trigger history.back().
  stack.pop();
  if (!top.close()) stack.push(top);
  if (hasHistoryEntry()) pushGuard();
  leaveIfClear();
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
 * Pass `history: false` when a route blocker already owns browser Back.
 * Return false to keep the overlay open when the user cancels dismissal.
 */
export function useOverlay(
  onClose: CloseOverlay,
  options: boolean | { active?: boolean; history?: boolean } = true,
) {
  const active = typeof options === "boolean" ? options : (options.active ?? true);
  const history = typeof options === "boolean" ? true : (options.history ?? true);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    ensureListeners();
    const entry: Entry = {
      id: nextId++,
      close: () => closeRef.current() !== false,
      history,
    };
    stack.push(entry);
    stackChanged();
    if (history) pushGuard();
    return () => {
      const idx = stack.indexOf(entry);
      if (idx !== -1) stack.splice(idx, 1);
      stackChanged();
      if (history && !hasHistoryEntry()) scheduleGuardCleanup();
    };
  }, [active, history]);
}
