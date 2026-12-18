import { useSyncExternalStore } from "react";

export const ANALYTICS_OPT_OUT_KEY = "speis.analytics.optOut";

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function isAnalyticsOptedOut(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(ANALYTICS_OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

export function setAnalyticsOptOut(optedOut: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      if (optedOut) {
        localStorage.setItem(ANALYTICS_OPT_OUT_KEY, "1");
      } else {
        localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
      }
    }
  } catch {
    // Ignore storage errors (private browsing, restricted storage, SSR).
  }
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ANALYTICS_OPT_OUT_KEY) listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useAnalyticsOptOut(): [boolean, (optedOut: boolean) => void] {
  const optedOut = useSyncExternalStore(subscribe, isAnalyticsOptedOut, () => false);
  return [optedOut, setAnalyticsOptOut];
}
