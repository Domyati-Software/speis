import { useTranslation } from "react-i18next";
import { LegalContact, LegalPage } from "./LegalPage";

const SECTIONS = [
  ["hostingHeading", "hostingBody"],
  ["authHeading", "authBody"],
  ["pantryHeading", "pantryBody"],
  ["receiptsHeading", "receiptsBody"],
  ["cookiesHeading", "cookiesBody"],
  ["analyticsHeading", "analyticsBody"],
  ["rightsHeading", "rightsBody"],
] as const;

export function Datenschutz() {
  const { t } = useTranslation();

  return (
    <LegalPage path="/datenschutz" title={t("legal.privacy.title")}>
      <p>{t("legal.privacy.intro")}</p>
      <LegalContact heading={t("legal.privacy.contactHeading")} email="datenschutz@speis.app" />

      {SECTIONS.map(([headingKey, bodyKey]) => (
        <section key={headingKey} className="border-t border-divider pt-5">
          <h2>{t(`legal.privacy.${headingKey}`)}</h2>
          <p>{t(`legal.privacy.${bodyKey}`)}</p>
        </section>
      ))}
    </LegalPage>
  );
}
