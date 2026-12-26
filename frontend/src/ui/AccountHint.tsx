import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useMe } from "../data/queries";
import { maskEmail } from "./account";
import { useSignOut } from "./useSignOut";

/**
 * "Signed in as b•••@gmail.com · Stock missing? Switch account": someone who signed in with
 * another Google account than the one holding their stock sees it before starting over.
 * Switching signs out the usual guarded way; the login then opens Google's account chooser.
 */
export function AccountHint({ redirect }: { redirect?: string }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const { signOut, leaving } = useSignOut();
  const navigate = useNavigate();
  if (!me) return null;
  const switchAccount = async () => {
    if (await signOut()) await navigate({ to: "/login", search: redirect ? { redirect } : {} });
  };
  return (
    <p className="m-0 text-center text-note font-semibold leading-snug text-ink-2">
      {t("account.signedInAs", { email: maskEmail(me.email) })}
      <span aria-hidden="true"> · </span>
      <span className="whitespace-nowrap max-[20rem]:whitespace-normal">
        {t("account.missing")}{" "}
        <button
          type="button"
          aria-busy={leaving}
          onClick={() => void switchAccount()}
          className="pressable action-text -my-3 max-[20rem]:my-0 aria-busy:opacity-50"
        >
          {t("account.switch")}
        </button>
      </span>
    </p>
  );
}
