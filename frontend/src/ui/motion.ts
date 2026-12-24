import { type RefObject, useLayoutEffect, useState } from "react";

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)";
/** From this width a sheet is a dialog in the middle of the screen. Tailwind's `sm`. */
const DIALOG_WIDTH = 640;
/** By then the blocks of a page have all arrived. */
const SETTLED_MS = 700;
/** A filter that swaps the whole list is not a row arriving. */
const MOST_ENTERING = 4;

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
 * itself, one that changes under your finger does. */
export function useChanged(value: unknown) {
  const [first] = useState(value);
  const [changed, setChanged] = useState(false);
  const hasChanged = changed || !Object.is(first, value);
  if (hasChanged && !changed) setChanged(true);
  return hasChanged;
}

/** A copy of an element pinned where the element is, for an exit after React removed it. Nobody
 * can reach the copy: it has no role, takes no focus and no pointer. */
function ghostOf(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const hasChildren = element.childElementCount > 0;
  const scrolled = hasChildren
    ? [element, ...element.querySelectorAll("*")].map((node) => node.scrollTop)
    : [];
  const ghost = element.cloneNode(true) as HTMLElement;
  for (const name of ["role", "aria-modal", "aria-label", "aria-labelledby", "tabindex", "id"]) {
    ghost.removeAttribute(name);
  }
  if (hasChildren) {
    for (const node of ghost.querySelectorAll("[id]")) node.removeAttribute("id");
  }
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    maxWidth: "none",
    maxHeight: "none",
    margin: "0",
    zIndex: "60",
    pointerEvents: "none",
    animation: "none",
  });
  return {
    ghost,
    show(host: HTMLElement) {
      host.append(ghost);
      if (!hasChildren) return;
      const nodes = [ghost, ...ghost.querySelectorAll("*")];
      scrolled.forEach((top, index) => {
        const node = nodes[index];
        if (top && node) node.scrollTop = top;
      });
    },
  };
}

function leave(ghost: HTMLElement, frames: Keyframe[], duration: number, easing: string) {
  const remove = () => {
    clearTimeout(timer);
    ghost.remove();
  };
  // A tab in the background never finishes an animation.
  const timer = setTimeout(remove, duration + 200);
  ghost.animate(frames, { duration, easing, fill: "forwards" }).finished.then(remove, remove);
}

let activeSheet: HTMLElement | null = null;

/** A closing sheet leaves the way it came: down on a phone, fading in the middle of a wide screen.
 * One sheet replacing another fades where it stands, so the two do not cross. `host` is the element
 * the sheet is rendered into, and the copy that plays the way out goes there too. */
export function useSheetExit(
  panel: RefObject<HTMLElement | null>,
  backdrop: RefObject<HTMLElement | null>,
  host: HTMLElement | null,
) {
  useLayoutEffect(() => {
    const sheet = panel.current;
    const shade = backdrop.current;
    if (!sheet || !shade || !host) return;
    activeSheet = sheet;
    return () => {
      // An automated browser looks for a text the instant a sheet closes and would find it twice,
      // once on the page and once on the copy. So the copy is for people only.
      if (stillMotion() || navigator.webdriver) {
        if (activeSheet === sheet) activeSheet = null;
        return;
      }
      const sheetGhost = ghostOf(sheet);
      const shadeGhost = ghostOf(shade);
      queueMicrotask(() => {
        // Strict Mode replays this effect while the sheet is still open.
        if (sheet.isConnected) return;
        const swapped = activeSheet !== null && activeSheet !== sheet;
        if (!swapped) activeSheet = null;
        shadeGhost.show(host);
        sheetGhost.show(host);
        leave(shadeGhost.ghost, [{ opacity: 1 }, { opacity: 0 }], 220, "ease-out");
        if (swapped) {
          leave(sheetGhost.ghost, [{ opacity: 1 }, { opacity: 0 }], 140, "ease-out");
        } else if (window.innerWidth < DIALOG_WIDTH) {
          const down = [{ transform: "none" }, { transform: "translateY(100%)" }];
          leave(sheetGhost.ghost, down, 240, EASE_IN);
        } else {
          const away = [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: "translateY(6px) scale(0.97)" },
          ];
          leave(sheetGhost.ghost, away, 160, EASE_IN);
        }
      });
    };
  }, [panel, backdrop, host]);
}

type Place = { x: number; y: number };

/** Where layout puts an element on the page. Unlike its bounding box this ignores a transform, so
 * an element that is still gliding reads as already there. */
function placeOf(element: HTMLElement): Place {
  let x = 0;
  let y = 0;
  for (let node: Element | null = element; node instanceof HTMLElement; node = node.offsetParent) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}

const TRACKED = ":scope > *, [data-motion]";

/** Makes a list move instead of jump. When a row arrives or leaves, the rows and blocks around it
 * glide to their new place, and a row that arrives grows in. Pass it as the `ref` of the page, and
 * put `data-motion` on each group and row inside; the page's own blocks are followed as they are.
 *
 * A row that leaves is simply gone: keeping it around for a goodbye would leave two rows with one
 * name on the page whenever a food moves from one group to another. */
export function listMotion(root: HTMLElement | null) {
  if (!root || stillMotion()) return;
  let places = new Map<HTMLElement, Place>();
  // The scroll position as of the last frame. A list that scrolls to keep its rows still under the
  // finger has then already made up for a change, and nothing may glide.
  let scroll = { x: window.scrollX, y: window.scrollY };
  const onScroll = () => {
    scroll = { x: window.scrollX, y: window.scrollY };
  };

  const measure = (animate: boolean) => {
    const before = places;
    const after = new Map<HTMLElement, Place>();
    for (const element of root.querySelectorAll<HTMLElement>(TRACKED)) {
      // Without an offset parent the element is not shown, so it has no place. A sticky bar has
      // one that follows the scroll position instead of the list.
      if (!element.offsetParent) continue;
      if (element.parentElement === root && getComputedStyle(element).position === "sticky")
        continue;
      after.set(element, placeOf(element));
    }
    places = after;
    const scrolled = { x: window.scrollX - scroll.x, y: window.scrollY - scroll.y };
    onScroll();
    if (!animate || before.size === 0) return;

    const entered = [...after.keys()].filter((element) => !before.has(element));
    const left = [...before.keys()].some((element) => !after.has(element));
    if (entered.length === 0 && !left) return;

    /** The nearest block around an element that is followed itself. */
    const groupOf = (element: HTMLElement) => {
      for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
        if (after.has(node)) return node;
      }
    };

    const shifts = new Map<HTMLElement, Place>();
    for (const [element, now] of after) {
      const was = before.get(element);
      if (was)
        shifts.set(element, { x: was.x - now.x + scrolled.x, y: was.y - now.y + scrolled.y });
    }
    const top = window.scrollY - window.innerHeight;
    const bottom = window.scrollY + 2 * window.innerHeight;
    for (const [element, shift] of shifts) {
      const now = after.get(element);
      if (!now || now.y + element.offsetHeight < top || now.y > bottom) continue;
      // A group carries its rows along, so a row moves only by what is left over.
      const group = groupOf(element);
      const carried = (group && shifts.get(group)) ?? { x: 0, y: 0 };
      const x = shift.x - carried.x;
      const y = shift.y - carried.y;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      element.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], {
        duration: 300,
        easing: EASE_OUT,
      });
    }

    const rows = entered.filter((element) => element.matches("[data-motion]"));
    if (rows.length > MOST_ENTERING) return;
    for (const element of rows) {
      const group = groupOf(element);
      if (group && rows.includes(group)) continue;
      element.animate(
        [
          { opacity: 0, transform: "scale(0.96)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 260, easing: EASE_OUT },
      );
    }
  };

  measure(false);
  // The first blocks arrive one after the other. A block that joins a page already standing
  // should not wait for its turn in that line.
  const settled = setTimeout(() => root.setAttribute("data-settled", ""), SETTLED_MS);
  const changes = new MutationObserver(() => measure(true));
  changes.observe(root, { childList: true, subtree: true });
  // A row that opens or a late image moves everything below it without a row coming or going.
  const sizes = new ResizeObserver(() => measure(false));
  sizes.observe(root);
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    clearTimeout(settled);
    changes.disconnect();
    sizes.disconnect();
    window.removeEventListener("scroll", onScroll);
  };
}
