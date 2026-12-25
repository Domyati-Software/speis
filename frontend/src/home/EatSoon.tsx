import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CookTonight } from "../recipes/CookTonight";
import { Icon } from "../ui/Icon";
import { CountChip, SectionTitle, Tile } from "../ui/parts";
import { useStockList } from "../ui/StockList";
import type { EatSoon as Schedule } from "./overview";

const PREVIEW = 3;

export function EatSoon({ householdId, schedule }: { householdId: string; schedule: Schedule }) {
  const { t } = useTranslation();
  const { first, next } = schedule;
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const stock = useStockList(householdId, [...first, ...next]);
  return (
    <>
      <section className="stock-section">
        <SectionTitle
          count={first.length}
          aside={
            first.length > PREVIEW && (
              <button
                type="button"
                className="pressable action-text -my-2 -mr-2"
                aria-expanded={all}
                onClick={() => setAll(!all)}
              >
                {all ? t("home.less") : t("home.more", { count: first.length - PREVIEW })}
                <Icon name={all ? "chevronUp" : "chevronDown"} size={16} />
              </button>
            )
          }
        >
          {t("home.eatSoon")}
        </SectionTitle>
        {stock.list(all ? first : first.slice(0, PREVIEW))}
        {next.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="pressable surface-group flex min-h-14 items-center gap-2 px-3 py-2 text-sm font-extrabold text-ink pointer-hover:border-green-line"
            >
              <span aria-hidden="true" className="mr-1 flex -space-x-2">
                {next.slice(0, PREVIEW).map((item) => (
                  <span key={item.id} className="rounded-xl ring-2 ring-card">
                    <Tile
                      short={item.short}
                      icon={item.icon}
                      tile={item.tile}
                      variant={item.variant}
                      size="sm"
                      homemade={item.homemade}
                    />
                  </span>
                ))}
              </span>
              {t("home.next3")} <CountChip count={next.length} />
              <Icon
                className="ml-auto shrink-0 text-brand-ink"
                name={expanded ? "chevronUp" : "chevronDown"}
                size={18}
              />
            </button>
            {expanded && stock.list(next)}
          </>
        )}
        {stock.sheets}
      </section>
      <CookTonight householdId={householdId} />
    </>
  );
}
