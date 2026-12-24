import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";

export function SettingsLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/settings"
      params={{ householdId }}
      aria-label={t("recipes.settings")}
      className="pressable -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-chip data-[status=active]:bg-brand-soft"
    >
      <Icon name="gear" size={20} className="shrink-0" />
    </Link>
  );
}
