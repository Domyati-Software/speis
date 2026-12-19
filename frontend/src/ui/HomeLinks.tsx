import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";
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

export function BackHome({
  householdId,
  fallback = "/h/$householdId",
  label,
}: {
  householdId: string;
  fallback?: "/h/$householdId" | "/h/$householdId/intelligence";
  label?: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <button
      type="button"
      aria-label={label ?? t("recipes.backHome")}
      onClick={() =>
        canGoBack
          ? router.history.back()
          : void router.navigate({ to: fallback, params: { householdId } })
      }
      className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
    >
      <Icon name="back" size={22} />
    </button>
  );
}
