import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../i18n";
import { Landing } from "./Landing";

describe.each(["de", "en"] as const)("landing page (%s)", (language) => {
  const i18n = createI18n(language);
  const page = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Landing />
    </I18nextProvider>,
  );

  it("prerenders three lines and an accessible outcome without an inert toggle", () => {
    const sample = page.match(/<aside class="pantry-slip".*?<\/aside>/s)?.[0] ?? "";
    expect(sample).toContain(i18n.t("landing.hero.sampleTitle"));
    expect(sample).toContain(i18n.t("landing.hero.sampleResult", { count: 3 }));
    expect(sample).toContain('role="status"');
    expect(sample).toContain('aria-atomic="true"');
    expect(sample.match(/<li>/g)).toHaveLength(3);
    expect(sample).not.toContain("<button");
  });

  it("shows four visible privacy facts before sign-up", () => {
    expect(page).toMatch(/id="privacy-title".*?class="site-cta"/s);
    const privacy = page.match(/<section class="site-privacy".*?<\/section>/s)?.[0] ?? "";
    expect(privacy).toContain(language === "de" ? "Deine Daten bei Speis" : "Your data at Speis");
    expect(privacy).toContain(language === "de" ? 'href="/datenschutz"' : 'href="/en/datenschutz"');
    expect(privacy.match(/<dt>/g)).toHaveLength(4);
    expect(privacy).toContain("Apple Intelligence");
    expect(privacy).toContain(language === "de" ? "Bonsammlung" : "receipt collection");
    expect(privacy).toContain(
      language === "de" ? "Sitzungscookie hält dich angemeldet" : "session cookie",
    );
    expect(privacy).toContain(language === "de" ? "bestätigst" : "final confirmation");
  });
});

it("only enables the sample rise when motion is allowed", () => {
  const illustrations = readFileSync(new URL("./IntelligenceDemo.css", import.meta.url), "utf8");
  expect(illustrations).toMatch(
    /@media \(prefers-reduced-motion: no-preference\) \{[^@]*animation: sample-rise 180ms var\(--ease-out\)/,
  );
});
