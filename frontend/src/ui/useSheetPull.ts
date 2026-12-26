import { type RefObject, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { personActs } from "./toastPlace";

/** The sheet takes a pull this far down from its upper edge, whatever stands there. */
const BAR_PX = 44;
/** Let go this far down, as a share of its height, the sheet closes. */
const FAR = 0.25;
/** A flick is this fast, in pixels per millisecond, at the moment of the lift. */
const FLICK = 0.5;
/** A finger that slips during a tap is fast too, but does not come this far. */
const FLICK_PX = 16;
/** The speed at the lift is that of the last moment. A finger that rested has none. */
const MOMENT_MS = 100;

/** Where the finger was, and when. */
export type Step = { y: number; at: number };

/** The finger, pen or mouse button that pulls the sheet. */
type Pull = {
  pointer: number;
  /** How far down the sheet stood when it was taken: it can still be on its way. */
  stood: number;
  from: Step;
  /** The steps of the last moment. */
  last: Step[];
};

const lately = (steps: Step[], now: number) => steps.filter(({ at }) => now - at <= MOMENT_MS);

/** Whether a sheet of this `height` closes when the finger that came `from` there lifts at `to`. */
export function letsGo(from: Step, last: Step[], to: Step, height: number) {
  const way = to.y - from.y;
  const [first = to] = lately(last, to.at);
  const speed = (to.y - first.y) / Math.max(1, to.at - first.at);
  if (speed <= -FLICK) return false;
  return way >= height * FAR || (speed >= FLICK && way >= FLICK_PX);
}

/** How far down a sheet stands. One that must not close this way gives a little and holds. */
const placeOf = ({ stood, from }: Pull, y: number, guarded: boolean) => {
  const way = Math.max(0, y - from.y);
  return Math.max(0, stood + (guarded ? Math.min(32, way / 5) : way));
};

/** How far down the sheet is on its way in, or back up. */
const standsAt = (panel: HTMLElement) => new DOMMatrix(getComputedStyle(panel).transform).m42;

const CONTROLS = "a, button, input, select, textarea, label, [role=button]";

/**
 * Lets a finger pull the sheet down by its bar and its heading, which take the refs from here. Far
 * enough or fast enough, the lift closes the sheet, and otherwise it goes back up. There is no pull
 * where the bar is not shown. A sheet that scrolls as a whole takes its heading along, so there
 * only the bar pulls.
 */
export function useSheetPull({
  panel,
  guarded,
  onClose,
}: {
  panel: RefObject<HTMLElement | null>;
  guarded: boolean;
  onClose: () => unknown;
}) {
  const shownBar = useRef<HTMLElement>(null);
  const pull = useRef<Pull>(undefined);
  /** How far down the sheet is, while a finger has it. */
  const [down, setDown] = useState<number>();

  const take = useEffectEvent((e: PointerEvent) => {
    const sheet = panel.current;
    if (!sheet || !shownBar.current?.offsetHeight || !e.isPrimary || e.button !== 0) return;
    if (!(e.target instanceof Element) || e.target.closest(CONTROLS)) return;
    // A mouse selects the text of the heading.
    if (e.pointerType === "mouse" && e.target !== shownBar.current) return;
    const depth = e.clientY - sheet.getBoundingClientRect().top + sheet.scrollTop;
    const scrolls =
      getComputedStyle(sheet).overflowY !== "visible" && sheet.scrollHeight > sheet.clientHeight;
    if (scrolls && depth > BAR_PX) return;
    const stood = standsAt(sheet);
    for (const moving of sheet.getAnimations()) moving.cancel();
    const from = { y: e.clientY, at: e.timeStamp };
    pull.current = { pointer: e.pointerId, stood, from, last: [from] };
    // All that follows comes here, also from outside the window.
    if (e.currentTarget instanceof Element) e.currentTarget.setPointerCapture(e.pointerId);
    setDown(stood);
  });

  const move = useEffectEvent((e: PointerEvent) => {
    const now = pull.current;
    if (now?.pointer !== e.pointerId) return;
    now.last = [...lately(now.last, e.timeStamp), { y: e.clientY, at: e.timeStamp }];
    setDown(placeOf(now, e.clientY, guarded));
  });

  const lift = useEffectEvent((e: PointerEvent) => {
    const done = pull.current;
    if (done?.pointer !== e.pointerId) return;
    pull.current = undefined;
    const to = { y: e.clientY, at: e.timeStamp };
    if (guarded || !letsGo(done.from, done.last, to, panel.current?.offsetHeight ?? 0)) {
      setDown(undefined);
      return;
    }
    personActs();
    onClose();
    // The way out begins where the finger let go. A sheet that stays after all goes back up.
    requestAnimationFrame(() => {
      if (!pull.current) setDown(undefined);
    });
  });

  /** The finger is gone without a lift: the browser took it, or the page was hidden. */
  const lose = useEffectEvent((e?: PointerEvent) => {
    if (!pull.current || (e && pull.current.pointer !== e.pointerId)) return;
    pull.current = undefined;
    setDown(undefined);
  });

  useEffect(() => {
    const hide = () => lose();
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  const heading = useCallback((part: HTMLElement) => {
    const listeners = new AbortController();
    const { signal } = listeners;
    part.addEventListener("pointerdown", (e) => take(e), { signal });
    part.addEventListener("pointermove", (e) => move(e), { signal });
    part.addEventListener("pointerup", (e) => lift(e), { signal });
    part.addEventListener("lostpointercapture", (e) => lose(e), { signal });
    // Otherwise the browser scrolls the page behind or reloads it, and takes the finger away.
    const keep = (e: TouchEvent) => {
      if (pull.current && e.cancelable) e.preventDefault();
    };
    part.addEventListener("touchmove", keep, { signal, passive: false });
    return () => listeners.abort();
  }, []);

  const bar = useCallback(
    (part: HTMLElement) => {
      shownBar.current = part;
      return heading(part);
    },
    [heading],
  );
  return { down, bar, heading };
}
