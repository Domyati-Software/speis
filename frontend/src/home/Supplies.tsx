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
  const { places, total, later, shopping, shoppers } = supplies;
  const showShopping = !total || shopping > 0 || shoppers.length > 0;
  const params = { householdId };
  return (
    <section className="flex min-w-0 flex-col gap-2">
      {total > 0 && (
        <>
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
            {places.map(({ place, count, soon }) => {
              const badge = soon > 0 ? t("home.soon", { count: soon }) : null;
              return (
                <Link
                  key={place.id}
                  to="/h/$householdId/inventory"
                  params={params}
                  search={{ place: place.id }}
                  aria-label={`${place.name} · ${count}${badge ? ` · ${badge}` : ""}`}
                  className={`pressable flex min-w-0 flex-col items-center gap-1 rounded-2xl px-1 py-3 max-[360px]:px-0.5 text-center text-ink no-underline pointer-hover:ring-1 pointer-hover:ring-green-line ${backgrounds[place.kind]}`}
                >
                  <span className="flex max-w-full items-center justify-center gap-1">
                    <span className="w-14 min-w-0 shrink max-[360px]:w-11">
                      <StorageArt kind={place.kind} />
                    </span>
                    <span className="flex shrink-0 flex-col items-center">
                      <span className="app-display text-title tabular-nums">{count}</span>
                      {badge && (
                        <span className="rounded-full bg-card px-1.5 py-0.5 text-micro max-[360px]:px-1 font-extrabold text-brand-ink tabular-nums">
                          {badge}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="text-note font-extrabold leading-tight [overflow-wrap:anywhere] max-[360px]:text-micro max-[360px]:tracking-tight">
                    {place.name}
                  </span>
                </Link>
              );
            })}
          </div>
        </>
      )}
      {(later || showShopping) && (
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
                <span className="block text-xs font-semibold text-ink-2">{t("home.nextDate")}</span>
                {lotName(later, later.variant)}
              </span>
              <span className="shrink-0 font-extrabold text-ink-2">
                {later.estimated && "~ "}
                {formatDayMonth(later.expiresOn, language)}
              </span>
              <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
            </Link>
          )}
          {showShopping && (
            <Link
              to="/h/$householdId/shopping"
              params={params}
              className="pressable flex min-h-13 items-center gap-3 first:rounded-t-2xl last:rounded-b-2xl px-3 py-2 text-sm font-bold text-ink no-underline pointer-hover:bg-chip"
            >
              <Icon name="basket" size={20} className="shrink-0 text-brand-ink" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {t("home.shopping")}
                {shoppers.length > 0 && (
                  <span className="block text-note text-ink-2">
                    {t("home.shoppers", { names: shoppers.join(", ") })}
                  </span>
                )}
              </span>
              {shopping > 0 && (
                <span className="shrink-0 font-extrabold text-ink-2 tabular-nums">
                  {t("shopping.openCount", { count: shopping })}
                </span>
              )}
              <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
