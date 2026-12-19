import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, StrokeSvg } from "../ui/Icon";
import { localizedPath, type PublicPath } from "./publicPaths";

const themeKey = "speis.publicTheme";

export function PublicLayout({ path, children }: { path: PublicPath; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [dark, setDark] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      setDark(localStorage.getItem(themeKey) === "dark");
    } catch {
      // Storage may be disabled.
    }
    setReady(true);
  }, []);

  function toggleTheme() {
    setDark(!dark);
    try {
      localStorage.setItem(themeKey, dark ? "light" : "dark");
    } catch {
      // The switch still works on this page.
    }
  }

  const themeLabel = t(dark ? "landing.nav.lightMode" : "landing.nav.darkMode");
  const lang = i18n.language.startsWith("de") ? "de" : "en";
  const next = lang === "de" ? "en" : "de";
  const home = localizedPath("/", lang);
  const landing = path === "/";
  const menuLabel = t("landing.nav.menu");
  const prefix = landing ? "" : home;
  const links = [
    [`${prefix}#problem`, t("landing.nav.features")],
    [`${prefix}#ereceipts`, t("landing.nav.receipts")],
    [`${prefix}#shopping`, t("landing.nav.shopping")],
    [`${prefix}#assistant`, t("landing.nav.assistant")],
  ] as const;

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
          <nav className="site-nav hidden md:flex" aria-label={menuLabel}>
            {links.map(([href, label]) => (
              <a key={href} href={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className="site-tools">
            <button
              type="button"
              className="site-theme pressable"
              aria-label={themeLabel}
              title={themeLabel}
              onClick={toggleTheme}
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
                  className="site-menu-trigger pressable grid place-items-center md:hidden"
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
                  className="site-menu md:hidden"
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
          <a href={home} className="flex items-center gap-3">
            <img src="/logo.svg" alt="" width="28" height="28" />
            {t("landing.footer.tagline")}
          </a>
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
        </div>
      </footer>
    </div>
  );
}
