import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useMe, useSignOut } from "../data/queries";
import { maskEmail } from "./account";
import { useEndToast } from "./toast";

/**
 * "Signed in as b•••@gmail.com · Stock missing? Switch account": someone who signed in with
 * another Google account than the one holding their stock sees it before starting over.
 * Switching signs out the usual guarded way; the login then opens Google's account chooser.
 */
export function AccountHint({ redirect }: { redirect?: string }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const signOut = useSignOut(useEndToast());
  const navigate = useNavigate();
  if (!me) return null;
  const switchAccount = async () => {
    if (await signOut()) await navigate({ to: "/login", search: redirect ? { redirect } : {} });
  };
  return (
    <p className="m-0 text-center text-note font-semibold leading-snug text-ink-2">
      {t("account.signedInAs", { email: maskEmail(me.email) })}
      <span aria-hidden="true"> · </span>
      <span className="whitespace-nowrap">
        {t("account.missing")}{" "}
        <button
          type="button"
          onClick={() => void switchAccount()}
          className="pressable action-text -my-3"
        >
          {t("account.switch")}
        </button>
      </span>
    </p>
  );
}
