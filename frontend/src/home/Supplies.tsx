import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { formatDayMonth } from "../ui/model";
import { SectionTitle, useLanguage, useLotName } from "../ui/parts";
import { StorageArt } from "../ui/StorageArt";
import type { Supplies as Contents } from "./overview";

const backgrounds = {
  fridge: "bg-brand-soft",
  freezer: "bg-freeze-ink/10",
  pantry: "bg-amber-soft",
  other: "bg-chip",
};

export function Supplies({ householdId, supplies }: { householdId: string; supplies: Contents }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const language = useLanguage();
  const { places, total, later, shopping } = supplies;
  const params = { householdId };
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <SectionTitle
        count={total}
        aside={
          <Link
            to="/h/$householdId/inventory"
            params={params}
            className="pressable action-text -my-2 -mr-2"
          >
            {t("home.viewAll")} <Icon name="chevronRight" size={16} />
          </Link>
        }
      >
        {t("home.stock")}
      </SectionTitle>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(30%,1fr))] gap-2">
        {places.map(({ place, count }) => (
          <Link
            key={place.id}
            to="/h/$householdId/inventory"
            params={params}
            search={{ place: place.id }}
            aria-label={`${place.name} · ${count}`}
            className={`pressable flex min-w-0 flex-col items-center gap-1 rounded-2xl px-1 py-3 text-center text-ink no-underline pointer-hover:ring-1 pointer-hover:ring-green-line ${backgrounds[place.kind]}`}
          >
            <span className="flex max-w-full items-center justify-center gap-1">
              <span className="w-14 shrink max-[360px]:w-11">
                <StorageArt kind={place.kind} />
              </span>
              <span className="app-display text-title tabular-nums">{count}</span>
            </span>
            <span className="text-note font-extrabold leading-tight [overflow-wrap:anywhere] max-[360px]:text-xs">
              {place.name}
            </span>
          </Link>
        ))}
      </div>
      {(later || shopping > 0) && (
        <div className="surface-group divide-y divide-divider">
          {later?.expiresOn && (
            <Link
              to="/h/$householdId/inventory"
              params={params}
              search={{ place: later.location.id }}
              className="pressable flex min-h-13 items-center gap-3 first:rounded-t-2xl last:rounded-b-2xl px-3 py-2 text-sm font-bold text-ink no-underline pointer-hover:bg-chip"
            >
              <Icon name="calendar" size={20} className="shrink-0 text-brand-ink" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {t("home.later", { name: lotName(later, later.variant) })}
              </span>
              <span className="font-extrabold text-ink-2">
                {later.estimated && "~ "}
                {formatDayMonth(later.expiresOn, language)}
              </span>
              <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
            </Link>
          )}
          {shopping > 0 && (
            <Link
              to="/h/$householdId/shopping"
              params={params}
              className="pressable flex min-h-13 items-center gap-3 first:rounded-t-2xl last:rounded-b-2xl px-3 py-2 text-sm font-bold text-ink no-underline pointer-hover:bg-chip"
            >
              <Icon name="basket" size={20} className="shrink-0 text-brand-ink" />
              <span className="flex-1">{t("home.shopping")}</span>
              <span className="font-extrabold text-ink-2 tabular-nums">
                {t("shopping.openCount", { count: shopping })}
              </span>
              <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
