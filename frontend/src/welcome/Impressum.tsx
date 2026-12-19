import { useTranslation } from "react-i18next";
import { LegalPage } from "./LegalPage";

export function Impressum() {
  const { t } = useTranslation();

  return (
    <LegalPage path="/impressum" title={t("legal.impressum.title")}>
      <section>
        <h2>{t("legal.impressum.ddgHeading")}</h2>
        <p>{t("legal.impressum.providerPlaceholder")}</p>
      </section>

      <section>
        <h2>{t("legal.impressum.contactHeading")}</h2>
        <p>{t("legal.impressum.contactPlaceholder")}</p>
      </section>

      <section>
        <h2>{t("legal.impressum.editorialHeading")}</h2>
        <p>{t("legal.impressum.editorialPlaceholder")}</p>
      </section>

      <section>
        <h2>{t("legal.impressum.disputeHeading")}</h2>
        <p>{t("legal.impressum.disputeBody")}</p>
      </section>
    </LegalPage>
  );
}
