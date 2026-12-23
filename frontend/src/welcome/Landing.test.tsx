import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../i18n";
import { Landing, SampleNote } from "./Landing";

describe.each(["de", "en"] as const)("landing page (%s)", (language) => {
  const i18n = createI18n(language);
  const hero = i18n.getResourceBundle(language, "translation").landing.hero;
  const render = (children: React.ReactNode) =>
    renderToStaticMarkup(<I18nextProvider i18n={i18n}>{children}</I18nextProvider>);

  it("prerenders the sample outcome and four visible privacy facts before sign-up", () => {
    const page = render(<Landing />);
    const sample = page.slice(page.indexOf("<aside"), page.indexOf("</aside>"));
    expect(sample).toContain(hero.sampleTitle);
    expect(sample).toContain(hero.sampleResult);
    expect(sample).not.toContain("<button");
    const privacy = page.slice(
      page.indexOf('id="privacy-title"'),
      page.indexOf('class="site-width site-cta"'),
    );
    expect(privacy).toContain(language === "de" ? "Deine Daten bei Speis" : "Your data at Speis");
    expect(privacy).toContain(language === "de" ? 'href="/datenschutz"' : 'href="/en/datenschutz"');
    expect(privacy.match(/<dt>/g)).toHaveLength(4);
    expect(privacy).toContain("Apple Intelligence");
    expect(privacy).toContain(language === "de" ? "Bonsammlung" : "receipt collection");
    expect(privacy).toContain(language === "de" ? "Cookie hält dich angemeldet" : "session cookie");
    expect(privacy).toContain(language === "de" ? "bestätigst" : "final confirmation");
  });

  it("switches the same three printed lines to illustrated expiry rows with a status", () => {
    const note = (stocked: boolean) => render(<SampleNote stocked={stocked} onToggle={() => {}} />);
    const receipt = note(false);
    expect(receipt).toContain(hero.sampleRead);
    expect(receipt).toContain('aria-controls="sample-items"');
    expect(receipt).not.toContain(hero.sampleResult);
    const stock = note(true);
    expect(stock).toContain(hero.sampleReset);
    expect(stock).toMatch(/role="status" aria-atomic="true"/);
    expect(stock).toContain(hero.sampleResult);
    for (const [index, color] of ["red", "green", "blue"].entries()) {
      const n = index + 1;
      expect(receipt).toContain(`1 × ${hero[`sampleLine${n}`]}`);
      expect(stock).toContain(`data-tile="${color}"`);
      expect(stock).toContain(hero[`previewItem${n}`]);
      expect(stock).toContain(hero[`previewItem${n}Meta`]);
    }
  });
});

it("only enables the sample rise when motion is allowed", () => {
  const illustrations = readFileSync(new URL("./illustrations.css", import.meta.url), "utf8");
  expect(illustrations).toMatch(
    /@media \(prefers-reduced-motion: no-preference\) \{[^@]*animation: sample-rise 180ms var\(--ease-out\)/,
  );
});
