import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { isServerAway } from "../data/api";
import { PrimaryButton } from "../ui/parts";
import { House } from "./House";

const reload = () => window.location.reload();

/** The household did not open. Either the server did not answer and this device has no copy, for
 * example offline after more than a week away, or the app itself failed. Only a new load asks again,
 * because the session opens once per page. */
export function HouseholdUnreachable({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const away = isServerAway(error);
  useEffect(() => {
    if (!away) return;
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [away]);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6 text-center text-ink">
      <div className="surface-feature px-3 py-6">
        <House />
      </div>
      <p role="alert" className="m-0 text-lg font-semibold">
        {t(away ? "flows.welcome.loadFailed" : "flows.welcome.broken")}
      </p>
      <PrimaryButton onClick={reload}>
        {t(away ? "flows.welcome.retry" : "flows.welcome.reload")}
      </PrimaryButton>
    </main>
  );
}
