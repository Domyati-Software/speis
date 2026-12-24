import type { ReactNode } from "react";
import { useChanged } from "./motion";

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
