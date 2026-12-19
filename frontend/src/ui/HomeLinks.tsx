import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useHousehold } from "../data/queries";
import { Icon } from "./Icon";
import { AvatarStack } from "./parts";

export function SettingsLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const household = useHousehold(householdId).data;
  return (
    <Link
      to="/h/$householdId/settings"
      params={{ householdId }}
      aria-label={t("recipes.settings")}
      className="pressable -mr-2 inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl px-2 text-ink hover:bg-chip data-[status=active]:bg-brand-soft"
    >
      <span className="hidden sm:block lg:hidden xl:block">
        <AvatarStack members={household?.members.slice(0, 3) ?? []} />
      </span>
      <span className="hidden max-w-28 truncate text-sm font-extrabold sm:inline lg:hidden xl:inline">
        {household?.name}
      </span>
      <Icon name="gear" size={20} className="shrink-0 text-ink-2" />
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
