import de from "../i18n/de.json";
import en from "../i18n/en.json";
import type { Language } from "./model";

const labels: Record<Language, ReadonlyMap<string, string>> = {
  de: new Map(Object.entries(de.variant.options)),
  en: new Map(Object.entries(en.variant.options)),
};

/** Only call for catalog suggestions. A household's own text stays literal. */
export function variantLabel(value: string, language: Language): string {
  return labels[language].get(value) ?? value;
}
