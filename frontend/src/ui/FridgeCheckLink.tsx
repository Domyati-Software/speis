import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";

export function FridgeCheckLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      className="pressable inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-basket px-3 text-sm font-semibold text-brand-ink no-underline"
    >
      <Icon name="check" size={16} />
      {t("check.title")}
    </Link>
  );
}
