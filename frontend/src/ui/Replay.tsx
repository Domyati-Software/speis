import { type ReactNode, useRef } from "react";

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

/** Plays an animation on its content each time `on` changes, and never when the page opens. Put it
 * inside the element that reads the value out, which has to stay the same one to be heard. */
export function Replay({
  on,
  scope,
  play,
  className = "",
  children,
}: {
  on: unknown;
  /** What the value is a value of, where that can change: the filter of a counted list. */
  scope?: unknown;
  play: "pop-in" | "tick-in";
  className?: string;
  children: ReactNode;
}) {
  const changed = useChanged(on, scope);
  return (
    <span key={String(on)} className={`${className} ${changed ? play : ""}`}>
      {children}
    </span>
  );
}
