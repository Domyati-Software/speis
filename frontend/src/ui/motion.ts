import { useRef } from "react";

const GLIDE_MS = 300;
const GROW_MS = 260;
const LEAVE_MS = 180;
/** A filter that swaps the whole list is not a row arriving or leaving: nothing grows, fades or
 * glides then. Dozens of rows in motion at once say nothing and cost a slow phone its frames. */
const MOST_AT_ONCE = 4;

/** True where the person asked their device for less motion. */
export function prefersReducedMotion() {
  return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** True where the person asked for less motion, and where the browser cannot animate at all. */
export function stillMotion() {
  return (
    typeof matchMedia !== "function" ||
    typeof Element.prototype.animate !== "function" ||
    prefersReducedMotion()
  );
}

/** False until the value first changes: a number that was there from the start does not announce
 * itself, one that changes under your finger does. A new `scope` starts over: the number then
 * differs because it counts something else. */
export function useChanged(value: unknown, scope?: unknown) {
  const start = useRef({ value, scope });
  const changed = useRef(false);
  if (!Object.is(start.current.scope, scope)) {
    start.current = { value, scope };
    changed.current = false;
  } else if (!Object.is(start.current.value, value)) changed.current = true;
  return changed.current;
}

export type Place = { x: number; y: number };
/** Where an element stood and how large it was, as of the last look at the page. */
type Box = Place & { width: number; height: number };
/** Where in the document a removed element was. */
type Home = { parent: HTMLElement; next: Node | null };

/** A picture of an element as it stands, for the moment it takes to leave. It has no name, no
 * role and no id, and it cannot be reached, read out or tapped, so nothing is on the page twice. */
export function pictureOf(element: HTMLElement) {
  const picture = element.cloneNode(true) as HTMLElement;
  for (const node of [picture, ...picture.querySelectorAll("[id], [role], [data-motion]")]) {
    for (const name of ["id", "role", "aria-modal", "aria-label", "aria-labelledby"]) {
      node.removeAttribute(name);
    }
    node.removeAttribute("data-motion");
  }
  picture.setAttribute("aria-hidden", "true");
  picture.inert = true;
  return picture;
}

/** How far each element that stayed has to glide to look as if it started where it was. `scrolled`
 * is how far the page itself moved meanwhile: a list that scrolls to keep its rows under the
 * finger has made up for the change already. A group carries its rows along, so a row inside a
 * group that glides moves only by what is left over. */
export function glides<T>(
  before: ReadonlyMap<T, Place>,
  after: ReadonlyMap<T, Place>,
  scrolled: Place,
  groupOf: (element: T) => T | undefined,
) {
  const shifts = new Map<T, Place>();
  for (const [element, now] of after) {
    const was = before.get(element);
    if (was) shifts.set(element, { x: was.x - now.x + scrolled.x, y: was.y - now.y + scrolled.y });
  }
  const moves = new Map<T, Place>();
  for (const [element, shift] of shifts) {
    const group = groupOf(element);
    const carried = (group && shifts.get(group)) ?? { x: 0, y: 0 };
    const move = { x: shift.x - carried.x, y: shift.y - carried.y };
    if (Math.abs(move.x) >= 1 || Math.abs(move.y) >= 1) moves.set(element, move);
  }
  return moves;
}

/** Where layout puts an element on the page. Unlike its bounding box this ignores a transform, so
 * an element that is still gliding reads as already there. `known` remembers the places of one
 * pass: the rows of a list share their offset parent, which is then measured once. */
function placeOf(element: HTMLElement, known = new Map<Element, Place>()): Place {
  const seen = known.get(element);
  if (seen) return seen;
  const parent = element.offsetParent;
  const base = parent instanceof HTMLElement ? placeOf(parent, known) : { x: 0, y: 0 };
  const place = { x: base.x + element.offsetLeft, y: base.y + element.offsetTop };
  known.set(element, place);
  return place;
}

/** How far a glide that is still running has the element from its place right now. */
function offsetOf(element: HTMLElement): Place {
  const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return { x: matrix.m41, y: matrix.m42 };
}

/** The blocks of the page, and every group and row marked `data-motion`. `data-motion="still"`
 * takes a block out: a sticky bar follows the scroll position, not the list. */
const FOLLOWED = ':scope > :not([data-motion="still"]), [data-motion]:not([data-motion="still"])';
/** Only what is marked grows in. A block of the page has its entrance from `index.css`. */
const GROWS = "[data-motion]";

/** Makes a page move instead of jump. When a row or a block arrives or leaves, the ones around it
 * glide to their new place, a row that arrives grows in and a row that leaves fades where it was.
 * `TabPage` and `DetailPage` attach it; inside them, put `data-motion` on each group and row of a
 * list.
 *
 * The row that fades is a picture of the one that left: it cannot be reached, read out or tapped,
 * so a food that moves from one group to another is never on the page twice. And only a row coming
 * or going starts a glide, so a row that opens under your finger moves nothing else. */
export function listMotion(root: HTMLElement | null) {
  if (!root || stillMotion()) return;
  const curve = getComputedStyle(root).getPropertyValue("--ease-out").trim() || "ease-out";
  const leaving = getComputedStyle(root).getPropertyValue("--ease-in").trim() || "ease-in";
  let boxes = new Map<HTMLElement, Box>();
  const gliding = new WeakMap<HTMLElement, Animation>();
  // The scroll position as of the last frame. A list that scrolls to keep its rows still under the
  // finger has then already made up for a change, and nothing may glide.
  let scroll = { x: window.scrollX, y: window.scrollY };
  const onScroll = () => {
    scroll = { x: window.scrollX, y: window.scrollY };
  };

  /** Leaves a picture of a row that was just removed where it stood, and lets it fade. */
  const fade = (row: HTMLElement, was: Box, { parent, next }: Home) => {
    if (!parent.isConnected) return;
    if (was.y + was.height < window.scrollY || was.y > window.scrollY + window.innerHeight) return;
    const copy = pictureOf(row);
    // Still, so nothing glides because of it.
    copy.setAttribute("data-motion", "still");
    copy.classList.add("row-leaving");
    Object.assign(copy.style, {
      position: "absolute",
      margin: "0",
      width: `${was.width}px`,
      height: `${was.height}px`,
      pointerEvents: "none",
    });
    parent.insertBefore(copy, next?.parentNode === parent ? next : null);
    const frame = copy.offsetParent instanceof HTMLElement ? copy.offsetParent : document.body;
    const origin = placeOf(frame);
    copy.style.left = `${was.x - origin.x - frame.clientLeft}px`;
    copy.style.top = `${was.y - origin.y - frame.clientTop}px`;
    const gone = copy.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "scale(0.96)" },
      ],
      { duration: LEAVE_MS, easing: leaving, fill: "forwards" },
    );
    const remove = () => copy.remove();
    gone.finished.then(remove, remove);
  };

  /** Looks where everything stands. After a change to the page, `removed` says where each element
   * that was taken out had been, and what came or went is set in motion. Without it the look only
   * remembers: a row that opens or a late image moves the rest without anything coming or going. */
  const measure = (removed: ReadonlyMap<HTMLElement, Home> | null) => {
    const before = boxes;
    const after = new Map<HTMLElement, Box>();
    const known = new Map<Element, Place>();
    for (const element of root.querySelectorAll<HTMLElement>(FOLLOWED)) {
      // Without an offset parent the element is not shown, or fixed to the screen: it has no
      // place on the page.
      if (!element.offsetParent) continue;
      after.set(element, {
        ...placeOf(element, known),
        width: element.offsetWidth,
        height: element.offsetHeight,
      });
    }
    boxes = after;
    const scrolled = { x: window.scrollX - scroll.x, y: window.scrollY - scroll.y };
    onScroll();
    if (!removed || before.size === 0) return;

    const coming = [...after.keys()].filter((element) => !before.has(element));
    const going = [...before.keys()].filter((element) => !after.has(element));
    if (coming.length === 0 && going.length === 0) return;
    const growing = coming.filter((element) => element.matches(GROWS));
    const fading = going.filter((element) => element.matches(GROWS));
    if (growing.length > MOST_AT_ONCE || fading.length > MOST_AT_ONCE) return;

    /** The nearest block around an element that is followed itself. */
    const groupOf = (element: HTMLElement) => {
      for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
        if (after.has(node)) return node;
      }
    };

    const top = window.scrollY - window.innerHeight;
    const bottom = window.scrollY + 2 * window.innerHeight;
    for (const [element, move] of glides(before, after, scrolled, groupOf)) {
      const now = after.get(element);
      // Nobody sees a glide more than a screen away.
      if (!now || now.y + now.height < top || now.y > bottom) continue;
      // A row still on its way from an earlier change sets off from where it is, not from where
      // it was going.
      const earlier = gliding.get(element);
      const under = earlier?.playState === "running" ? offsetOf(element) : { x: 0, y: 0 };
      earlier?.cancel();
      gliding.set(
        element,
        element.animate(
          [
            { transform: `translate(${move.x + under.x}px, ${move.y + under.y}px)` },
            { transform: "none" },
          ],
          { duration: GLIDE_MS, easing: curve },
        ),
      );
    }

    for (const element of growing) {
      const group = groupOf(element);
      if (group && growing.includes(group)) continue;
      element.animate(
        [
          { opacity: 0, transform: "scale(0.96)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: GROW_MS, easing: curve },
      );
    }

    // A row that only moved to another place in the list is still on the page, and has not left.
    for (const row of fading) {
      const was = before.get(row);
      const home = removed.get(row);
      if (was && home) fade(row, was, home);
    }
  };

  measure(null);
  // The first blocks arrive one after the other (`index.css`). Once they have, the page stands,
  // and a block that joins it later should not wait for a turn in that line.
  let attached = true;
  const entrance = [...root.children].flatMap((block) => block.getAnimations());
  void Promise.allSettled(entrance.map((animation) => animation.finished)).then(() => {
    if (attached) root.setAttribute("data-settled", "");
  });
  const changes = new MutationObserver((records) => {
    const removed = new Map<HTMLElement, Home>();
    for (const { removedNodes, target, nextSibling } of records) {
      if (!(target instanceof HTMLElement)) continue;
      for (const node of removedNodes) {
        if (node instanceof HTMLElement) removed.set(node, { parent: target, next: nextSibling });
      }
    }
    measure(removed);
  });
  changes.observe(root, { childList: true, subtree: true });
  // A row that opens or a late image moves everything below it without a row coming or going.
  const resized = new ResizeObserver(() => measure(null));
  resized.observe(root);
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    attached = false;
    changes.disconnect();
    resized.disconnect();
    window.removeEventListener("scroll", onScroll);
  };
}
