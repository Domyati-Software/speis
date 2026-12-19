import { createInstance } from "i18next";
import de from "./de.json";
import en from "./en.json";

export type Language = "de" | "en";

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
