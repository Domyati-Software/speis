import { createContext, useLayoutEffect, useState } from "react";

const key = "speis.theme";
const legacyKey = "speis.publicTheme";

export const ThemeContext = createContext<{ dark: boolean; toggle: () => void } | null>(null);

export function useAppTheme() {
  const [choice, setChoice] = useState<boolean>();
  const [systemDark, setSystemDark] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    sync();
    try {
      const saved = localStorage.getItem(key) ?? localStorage.getItem(legacyKey);
      if (saved === "dark" || saved === "light") {
        setChoice(saved === "dark");
        if (localStorage.getItem(legacyKey) !== null) {
          localStorage.setItem(key, saved);
          localStorage.removeItem(legacyKey);
        }
      }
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
