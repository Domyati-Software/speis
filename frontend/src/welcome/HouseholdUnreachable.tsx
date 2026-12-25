import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { PrimaryButton } from "../ui/parts";
import { House } from "./House";

const reload = () => window.location.reload();

/** The server did not answer and this device has no copy, for example offline after more than a week
 * away. Only a new load asks again, because the session opens once per page. */
export function HouseholdUnreachable() {
  const { t } = useTranslation();
  useEffect(() => {
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6 text-center text-ink">
      <div className="surface-feature px-3 py-6">
        <House />
      </div>
      <p role="alert" className="m-0 text-lg font-semibold">
        {t("flows.welcome.loadFailed")}
      </p>
      <PrimaryButton onClick={reload}>{t("flows.welcome.retry")}</PrimaryButton>
    </main>
  );
}
