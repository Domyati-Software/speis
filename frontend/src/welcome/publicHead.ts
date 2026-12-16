import type { Language } from "../i18n";
import de from "../i18n/de.json";
import en from "../i18n/en.json";
import { localizedPath, type PublicPath } from "./publicPaths";

export function publicHead(path: PublicPath, lang: Language) {
  const { landing, legal } = lang === "de" ? de : en;
  const { metaTitle: title, metaDescription: description } =
    path === "/" ? landing : path === "/impressum" ? legal.impressum : legal.privacy;
  const url = __SITE_URL__ + localizedPath(path, lang);
  return {
    meta: [
      { name: "viewport", content: "width=device-width, initial-scale=1.0, viewport-fit=cover" },
      { title },
      { name: "description", content: description },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Speis" },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:image", content: `${__SITE_URL__}/groceries-800.webp` },
      {
        property: "og:image:alt",
        content:
          lang === "de"
            ? "Frisches Gemüse und Baguette in einer Einkaufstasche"
            : "Fresh vegetables and a baguette in a grocery bag",
      },
      { property: "og:locale", content: lang === "de" ? "de_DE" : "en_US" },
      { name: "twitter:card", content: "summary" },
      {
        "script:ld+json": {
          "@context": "https://schema.org",
          "@type": path === "/" ? "WebSite" : "WebPage",
          name: path === "/" ? "Speis" : title,
          description,
          url,
          inLanguage: lang,
        },
      },
    ],
    links: [
      { rel: "canonical", href: url },
      ...(["de", "en"] as const).map((language) => ({
        rel: "alternate",
        hrefLang: language,
        href: __SITE_URL__ + localizedPath(path, language),
      })),
      { rel: "alternate", hrefLang: "x-default", href: __SITE_URL__ + path },
    ],
  };
}
