import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether the window matches a media query, kept current while it changes. For the few places
 * where a part moves in the document and a class cannot move it.
 */
export function useMedia(query: string): boolean {
  // A new function on every render would make React listen again each time.
  const subscribe = useCallback(
    (change: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", change);
      return () => media.removeEventListener("change", change);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
