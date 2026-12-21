import { createInstance } from "i18next";
import de from "./de.json";
import en from "./en.json";

export type Language = "de" | "en";

const signInKey = "speis.signInLanguage";

/** Keep the public page's language through sign-in and retries in this tab. */
export function rememberSignInLanguage(language: Language) {
  try {
    sessionStorage.setItem(signInKey, language);
  } catch {
    // Storage may be disabled.
  }
}

export function signInLanguage(): Language | undefined {
  try {
    const saved = sessionStorage.getItem(signInKey);
    if (saved === "de" || saved === "en") return saved;
  } catch {
    // Fall back to the browser language.
  }
}

export function browserLanguage(languages: readonly string[]): Language {
  for (const language of languages) {
    const primary = language.slice(0, 2).toLowerCase();
    if (primary === "de" || primary === "en") return primary;
  }
  return "de";
}

export function createI18n(language: Language) {
  const instance = createInstance();
  void instance.init({
    resources: { de: { translation: de }, en: { translation: en } },
    lng: language,
    fallbackLng: "de",
    interpolation: { escapeValue: false },
  });
  return instance;
}
