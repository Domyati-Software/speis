import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import "../i18n";
import { Page, WelcomeSettlingContext } from "./WelcomePage";

describe("WelcomePage settling", () => {
  const render = (settling: boolean) =>
    renderToStaticMarkup(
      <WelcomeSettlingContext.Provider value={settling}>
        <Page progress={{ step: 2, of: 4 }} footer={<button type="button">Next</button>}>
          <p>Step body</p>
        </Page>
      </WelcomeSettlingContext.Provider>,
    );

  it("marks only the footer container inert while settling and keeps progress accessible", () => {
    const settled = render(false);
    const settling = render(true);
    expect(settled).not.toContain("inert");
    expect(settling).toMatch(/<div[^>]*inert=""[^>]*><button[^>]*>Next<\/button><\/div>/);
    expect(settling).toMatch(/<\/div><div role="img"/);
  });
});
