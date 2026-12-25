import { useState } from "react";

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** Whether this device closed a banner for good, and closing it. */
export function useDismissed(key: string): [dismissed: boolean, dismiss: () => void] {
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const dismiss = () => {
    setDismissedKey(key);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // Without storage the banner comes back on the next visit, which is harmless.
    }
  };
  return [dismissedKey === key || read(key), dismiss];
}
