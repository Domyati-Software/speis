import { useTranslation } from "react-i18next";
import { LegalContact, LegalPage } from "./LegalPage";

export function Impressum() {
  const { t } = useTranslation();

  return (
    <LegalPage path="/impressum" title={t("legal.impressum.title")}>
      <LegalContact heading={t("legal.impressum.contactHeading")} email="kontakt@speis.app" />

      <section>
        <h2>{t("legal.impressum.disputeHeading")}</h2>
        <p>{t("legal.impressum.disputeBody")}</p>
      </section>
    </LegalPage>
  );
}
