import { useSyncExternalStore } from "react";

export const ANALYTICS_OPT_OUT_KEY = "speis.analytics.optOut";

const listeners = new Set<() => void>();
let memoryOptOut: boolean | null = null;

function notify(): void {
  for (const listener of listeners) listener();
}

export function isAnalyticsOptedOut(): boolean {
  if (memoryOptOut !== null) return memoryOptOut;
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(ANALYTICS_OPT_OUT_KEY) === "1";
  } catch {
    // Fail closed when device storage cannot be read.
    return true;
  }
}

export function setAnalyticsOptOut(optedOut: boolean): void {
  memoryOptOut = optedOut;
  try {
    if (typeof localStorage !== "undefined") {
      if (optedOut) {
        localStorage.setItem(ANALYTICS_OPT_OUT_KEY, "1");
      } else {
        localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
      }
    }
  } catch {
    // Keep the denial in memory when storage writes are blocked.
  }
  notify();
}

export function resetAnalyticsPreferenceMemory(): void {
  memoryOptOut = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ANALYTICS_OPT_OUT_KEY) {
      memoryOptOut = null;
      listener();
    }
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
