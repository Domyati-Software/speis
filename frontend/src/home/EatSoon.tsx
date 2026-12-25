import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CookTonight } from "../recipes/CookTonight";
import { Icon } from "../ui/Icon";
import { SectionTitle } from "../ui/parts";
import { useStockList } from "../ui/StockList";
import type { EatSoon as Schedule } from "./overview";

const PREVIEW = 4;

export function EatSoon({ householdId, schedule }: { householdId: string; schedule: Schedule }) {
  const { t } = useTranslation();
  const { pressing } = schedule;
  const [expanded, setExpanded] = useState(false);
  const stock = useStockList(householdId, pressing);
  const extra = pressing.length - PREVIEW;
  const folded = extra > 1 && !expanded;
  return (
    <>
      <section className="stock-section">
        <SectionTitle count={pressing.length}>{t("home.eatSoon")}</SectionTitle>
        {stock.list(folded ? pressing.slice(0, PREVIEW) : pressing)}
        {extra > 1 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="pressable action-text self-center"
          >
            {expanded ? t("home.less") : t("home.more", { count: extra })}
            <Icon name={expanded ? "chevronUp" : "chevronDown"} size={16} />
          </button>
        )}
        {stock.sheets}
      </section>
      <CookTonight householdId={householdId} />
    </>
  );
}
