import { createContext, useLayoutEffect, useState } from "react";

const key = "speis.theme";

export const ThemeContext = createContext<{ dark: boolean; toggle: () => void } | null>(null);

export function useAppTheme() {
  const [choice, setChoice] = useState<boolean>();
  const [systemDark, setSystemDark] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    sync();
    try {
      const saved = localStorage.getItem(key);
      if (saved === "dark" || saved === "light") setChoice(saved === "dark");
    } catch {
      // Keep following the device when storage is disabled.
    }
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const dark = choice ?? systemDark;
  function toggle() {
    setChoice(!dark);
    try {
      localStorage.setItem(key, dark ? "light" : "dark");
    } catch {
      // The choice still applies for this session.
    }
  }
  return { dark, toggle };
}
