import {
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { Place } from "./motion";

/** A finger that goes further than this is no longer a tap. Browsers draw the line here too. */
const TAP_PX = 16;
/** A finger that lifts this far from where it began has sent the card away. */
const AWAY_PX = 40;

/** A finger, pen or mouse button that went down on the card. */
type Press = {
  pointer: number;
  /** The content of the card it went down on. */
  content: number;
  /** The button it began on. */
  button: Element | null;
  /** False for good once it went too far, also when it comes back. */
  tap: boolean;
  /** The first finger pulls the card. A mouse does not: it selects the text. */
  swipes: boolean;
  from: Place;
  /** How far it is from where it began. */
  way: Place;
};

export const buttonOf = (target: EventTarget) =>
  target instanceof Element ? target.closest("button") : null;

/** A busy page gets several moves as one. The way out and back is then only in their list. */
function follow(press: Press, e: PointerEvent): Press {
  const wayTo = (at: PointerEvent) => ({
    x: at.clientX - press.from.x,
    y: at.clientY - press.from.y,
  });
  const way = wayTo(e);
  const all = [...(e.getCoalescedEvents?.() ?? []).map(wayTo), way];
  return { ...press, way, tap: press.tap && all.every(({ x, y }) => Math.hypot(x, y) <= TAP_PX) };
}

/** Where a finger has pulled the card: down and to the sides with it, and not up. */
function pullOf({ way }: Press) {
  const x = Math.sign(way.x) * Math.max(0, Math.abs(way.x) - Math.max(0, -way.y));
  const y = Math.max(0, way.y);
  const far = Math.hypot(x, y);
  const share = far > TAP_PX ? 1 - TAP_PX / far : 0;
  return { x: x * share, y: y * share, away: far >= AWAY_PX };
}

/**
 * The presses on a card whose content can change under a finger. Each one lasts until its own lift,
 * whatever the others do. `onAway` hears that a finger has sent this `content` away, and how far it
 * had pulled the card.
 */
export function usePresses(content: number, onAway: (pulled: Place) => void) {
  // The window's events read the ref, and the page shows the state.
  const presses = useRef<readonly Press[]>([]);
  const [down, setDown] = useState(presses.current);
  const update = (next: readonly Press[]) => {
    presses.current = next;
    setDown(next);
  };
  /** The press that ended last. Its click comes next. */
  const lifted = useRef<Press>(undefined);
  // The click comes after the lift, so the height lasts until the content it lands on is gone.
  const [floor, setFloor] = useState<{ content: number; height: number }>();

  const move = useEffectEvent((e: PointerEvent) => {
    if (!presses.current.some(({ pointer }) => pointer === e.pointerId)) return;
    update(
      presses.current.map((press) => (press.pointer === e.pointerId ? follow(press, e) : press)),
    );
  });
  const end = useEffectEvent((e: PointerEvent) => {
    const began = presses.current.find(({ pointer }) => pointer === e.pointerId);
    if (!began) return;
    update(presses.current.filter((other) => other !== began));
    setFloor((last) => last && { ...last, content });
    if (e.type !== "pointerup") return;
    const press = follow(began, e);
    lifted.current = press;
    const { away, ...pulled } = pullOf(press);
    if (away && press.swipes && press.content === content) onAway(pulled);
  });
  const hide = useEffectEvent(() => update([]));

  // The window sees a press all the way. The button it began on does not: the pointer can leave it
  // in one move, and the button itself can go.
  useEffect(() => {
    const listeners = new AbortController();
    const all = { capture: true, signal: listeners.signal };
    window.addEventListener("pointermove", (e) => move(e), all);
    window.addEventListener("pointerup", (e) => end(e), all);
    window.addEventListener("pointercancel", (e) => end(e), all);
    window.addEventListener("visibilitychange", () => hide(), all);
    return () => listeners.abort();
  }, []);

  const swipe = down.find((press) => press.swipes && press.content === content);
  const held = down.length > 0;
  return {
    /** Something is down on the card. */
    held,
    /** Where a finger has pulled this content. */
    pull: swipe && pullOf(swipe),
    /** A card that got shorter under a finger would let its click through to the page. */
    minHeight: held || floor?.content === content ? floor?.height : undefined,
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      lifted.current = undefined;
      // The end of an earlier press can get lost, as when a menu opens over the page.
      const others = presses.current.filter(({ pointer }) => pointer !== e.pointerId);
      const press = {
        pointer: e.pointerId,
        content,
        button: buttonOf(e.target),
        tap: true,
        swipes: others.length === 0 && e.pointerType !== "mouse",
        from: { x: e.clientX, y: e.clientY },
        way: { x: 0, y: 0 },
      };
      update([...others, press]);
      setFloor({ content, height: e.currentTarget.getBoundingClientRect().height });
    },
    /**
     * The content can change while a finger is down, and the click then goes to whatever is under
     * the finger when it lifts. So a button acts only on a press that began on it and stayed a tap.
     * The keyboard and assistive tools click without a press.
     */
    act: (action: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
      const press = lifted.current;
      lifted.current = undefined;
      // In an older Safari a click does not say which pointer it came from.
      const { pointerId = press?.pointer } = e.nativeEvent as Partial<PointerEvent>;
      const tapped = press?.tap && press.pointer === pointerId && press.button === e.currentTarget;
      if (tapped || e.detail === 0) action();
    },
  };
}
