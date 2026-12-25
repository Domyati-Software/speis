import { useState } from "react";

function wasDismissed(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function useDismissed(key: string) {
  const [closed, setClosed] = useState<string>();
  const dismiss = () => {
    setClosed(key);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // The dismissal still lasts for this visit when storage is unavailable.
    }
  };
  return [closed === key || wasDismissed(key), dismiss] as const;
}
