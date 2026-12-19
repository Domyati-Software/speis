import type { Language } from "../i18n";

export const publicPaths = ["/", "/impressum", "/datenschutz"] as const;
export type PublicPath = (typeof publicPaths)[number];

export function localizedPath(path: PublicPath, language: Language) {
  return language === "de" ? path : path === "/" ? "/en" : `/en${path}`;
}

export function publicLanguage(pathname: string): Language | undefined {
  const path = pathname.replace(/\/$/, "") || "/";
  return (["de", "en"] as const).find((lang) =>
    publicPaths.some((route) => localizedPath(route, lang) === path),
  );
}
