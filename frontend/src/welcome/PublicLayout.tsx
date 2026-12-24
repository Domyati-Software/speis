import { useHydrated } from "@tanstack/react-router";
import { type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { Icon, StrokeSvg } from "../ui/Icon";
import { ThemeContext } from "../ui/theme";
import { localizedPath, type PublicPath } from "./publicPaths";

export function PublicLayout({ path, children }: { path: PublicPath; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const ready = useHydrated();
  const theme = useContext(ThemeContext);
  const dark = theme?.dark;

  const themeLabel = t(dark ? "landing.nav.lightMode" : "landing.nav.darkMode");
  const lang = i18n.language.startsWith("de") ? "de" : "en";
  const next = lang === "de" ? "en" : "de";
  const home = localizedPath("/", lang);
  const landing = path === "/";
  const menuLabel = t("landing.nav.menu");
  const prefix = landing ? "" : home;
  const links: [string, string][] = [
    [`${prefix}#ereceipts`, t("landing.nav.receipts")],
    [`${prefix}#problem`, t(landing ? "tabs.inventory" : "landing.nav.features")],
    [`${prefix}#shopping`, t("landing.nav.shopping")],
    [`${prefix}#assistant`, t("landing.nav.assistant")],
  ];
  if (landing) links.push(["#recipes", t("recipes.tab")]);
  const productLinks = links.map(([href, label]) => (
    <a key={href} href={href}>
      {label}
    </a>
  ));

  return (
    <div
      className={landing ? "speis-public site-landing" : "speis-public"}
      id="top"
      data-theme={dark ? "dark" : "light"}
    >
      <meta name="theme-color" content={dark ? "#102219" : landing ? "#fffcf4" : "#ffffff"} />
      {landing && (
        <a className="site-skip" href="#main">
          {t("landing.nav.skip")}
        </a>
      )}
      <header className="site-bar">
        <div className="site-width flex items-center justify-between gap-3">
          <a className="site-mark" id="landing-brand" href={landing ? "#top" : home}>
            <img src="/logo.svg" width="36" height="36" alt="" />
            Speis
          </a>
          <nav
            className={landing ? "site-nav hidden lg:flex" : "site-nav hidden md:flex"}
            aria-label={menuLabel}
          >
            {productLinks}
          </nav>
          <div className="site-tools">
            <button
              type="button"
              className="site-theme pressable"
              aria-label={themeLabel}
              title={themeLabel}
              onClick={theme?.toggle}
              disabled={!ready}
            >
              <Icon name={dark ? "sun" : "moon"} size={20} />
            </button>
            <a
              className="site-language"
              id={landing ? "landing-lang-toggle" : "legal-lang-toggle"}
              href={localizedPath(path, next)}
              hrefLang={next}
              aria-label={next === "en" ? "English" : "Deutsch"}
            >
              <Icon name="globe" size={18} />
              {next.toUpperCase()}
            </a>
            <a href="/login" id="landing-nav-signin" className="site-login pressable">
              {t("landing.nav.signIn")}
            </a>
            {landing && (
              <>
                <button
                  type="button"
                  className="site-menu-trigger pressable grid place-items-center lg:hidden"
                  popoverTarget="site-menu"
                  disabled={!ready}
                  aria-label={menuLabel}
                >
                  <StrokeSvg size={22}>
                    <path d="M3 5h18M3 12h18M3 19h18" />
                  </StrokeSvg>
                </button>
                <nav
                  id="site-menu"
                  className="site-menu lg:hidden"
                  popover="auto"
                  aria-label={menuLabel}
                >
                  {links.map(([href, label]) => (
                    <a
                      key={href}
                      href={href}
                      onClick={(event) => event.currentTarget.closest("nav")?.hidePopover()}
                    >
                      {label}
                      <Icon name="down" size={18} />
                    </a>
                  ))}
                </nav>
              </>
            )}
          </div>
        </div>
      </header>
      {children}
      <footer className="site-foot">
        <div className="site-width flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {landing ? (
            <>
              <div>
                <a className="site-mark" href="#top">
                  <img src="/logo.svg" width="36" height="36" alt="" />
                  Speis
                </a>
                <p>{t("landing.footer.about")}</p>
              </div>
              <nav className="foot-product" aria-label={t("landing.footer.product")}>
                {productLinks}
                <a href="#faq">{t("landing.faq.title")}</a>
              </nav>
            </>
          ) : (
            <a href={home} className="flex items-center gap-3">
              <img src="/logo.svg" alt="" width="28" height="28" />
              {t("landing.footer.tagline")}
            </a>
          )}
          <nav
            className="flex flex-wrap gap-x-6 font-extrabold"
            aria-label={t("landing.footer.legal")}
          >
            <a
              id="landing-footer-impressum"
              href={localizedPath("/impressum", lang)}
              aria-current={path === "/impressum" ? "page" : undefined}
            >
              {t("landing.footer.impressum")}
            </a>
            <a
              id="landing-footer-privacy"
              href={localizedPath("/datenschutz", lang)}
              aria-current={path === "/datenschutz" ? "page" : undefined}
            >
              {t("landing.footer.privacy")}
            </a>
            <a href="/login">{t("landing.nav.signIn")}</a>
          </nav>
          {landing && (
            <>
              <a className="foot-top" href="#top" aria-label={t("landing.footer.top")}>
                <Icon name="down" className="rotate-180" />
              </a>
              <div className="foot-word" aria-hidden="true">
                Speis
              </div>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
