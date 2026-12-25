import { useSyncExternalStore } from "react";

/** An app back after this long looks for a new version. A trip to the file picker is shorter,
 * so the photos just picked are never lost to a reload. */
const AWAY_MS = 10 * 60_000;
/** Asks the server for its build at most this often, however often the app comes back. */
const ASK_EVERY_MS = 60_000;

let newer: string | undefined;
let dismissed: string | undefined;
const listeners = new Set<() => void>();

/** Whether the server has a newer build than the one running. A server that answers anything
 * but a build id, such as the dev server, never counts as newer. */
async function askServer() {
  try {
    const response = await fetch("/version.json", { cache: "no-store" });
    const { id } = (await response.json()) as { id?: unknown };
    if (typeof id !== "string" || id === __BUILD_ID__ || id === newer) return;
    newer = id;
    for (const listener of listeners) listener();
  } catch {
    // Offline, or no build id to compare: nothing to offer.
  }
}

/**
 * Keeps the app on the server's build. Reloads when a new version takes over, and when the app
 * comes back asks the server which build it has (see `useNewVersion`) and, after a while away,
 * lets the service worker fetch it. A first install takes over a page that already runs the new
 * code, so it does not reload. Call it before anything the app waits for, or the page misses a
 * version that takes over meanwhile, and the service worker reloads it at another screen (`sw.ts`).
 */
export function keepUpdated() {
  const workers = navigator.serviceWorker;
  let controlled = Boolean(workers?.controller);
  workers?.addEventListener("controllerchange", () => {
    if (controlled) location.reload();
    controlled = true;
  });
  // The browser checks the service worker itself on start, so only a return counts as away.
  let hiddenAt = Date.now();
  let askedAt = 0;
  const back = () => {
    if (Date.now() - askedAt >= ASK_EVERY_MS) {
      askedAt = Date.now();
      void askServer();
    }
    if (workers && Date.now() - hiddenAt >= AWAY_MS) void workers.ready.then((r) => r.update());
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else back();
  });
  back();
}

/** Keep a dismissal across route changes, until a different build is available. */
export function dismissNewVersion() {
  dismissed = newer;
  for (const listener of listeners) listener();
}

/** Whether to offer a newer build. */
export function useNewVersion(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => newer !== dismissed,
    () => false,
  );
}

/**
 * Loads the newer build. The service worker serves the app from its cache, so a plain reload
 * would show the old build again: it fetches the new worker, and `keepUpdated` reloads once that
 * worker takes over. Without a worker, or with nothing new to install, a reload is enough.
 */
export async function loadNewVersion() {
  const registration = await navigator.serviceWorker?.getRegistration();
  const pending = () => registration?.installing ?? registration?.waiting;
  if (!pending()) await registration?.update().catch(() => undefined);
  if (!pending()) location.reload();
}
