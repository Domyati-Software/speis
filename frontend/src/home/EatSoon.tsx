import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { CookTonight } from "../recipes/CookTonight";
import { FridgeCheckLink } from "../ui/FridgeCheckLink";
import { Icon } from "../ui/Icon";
import { formatDayMonth, type StockItem } from "../ui/model";
import { CountChip, useLanguage, useLotName } from "../ui/parts";
import { StockCard } from "../ui/StockCard";
import { useLotSheets } from "../ui/StockList";
import { previewCount, ROWS, type EatSoon as Schedule } from "./overview";

/**
 * The first answer on Home: what wants eating, and the action for each lot beside it. A calm day
 * says so and names the next date. An empty kitchen asks for the next shop.
 */
export function EatSoon({
  householdId,
  schedule,
  stocked,
  basket,
  checkDue,
}: {
  householdId: string;
  schedule: Schedule;
  stocked: boolean;
  /** Lots a check would ask about. Above zero, Home's notice already offers the check. */
  checkDue: number;
  /** Ticked entries wait in the basket, so the basket card already asks to unpack. */
  basket: boolean;
}) {
  const { t } = useTranslation();
  const { pressing, due, next } = schedule;
  if (!stocked)
    return (
      <Card verdict={t("home.emptyStock")}>
        <div className="flex flex-col gap-3 px-3.5 pb-3.5">
          <p className="m-0 text-sm font-semibold text-ink-2">{t("home.emptyBody")}</p>
          {!basket && (
            <Link
              to="/h/$householdId/add"
              params={{ householdId }}
              className="pressable action-primary action-compact"
            >
              <Icon name="basket" size={20} /> {t("home.unpack")}
            </Link>
          )}
        </div>
      </Card>
    );
  if (!due)
    return (
      <Card title={t("home.eatSoon")} verdict={t("home.calm")}>
        {next && <Next householdId={householdId} lot={next} />}
        {checkDue === 0 && (
          <div className="border-divider border-t px-3.5 py-2.5">
            <FridgeCheckLink householdId={householdId} count={0} />
          </div>
        )}
      </Card>
    );
  return (
    <>
      <Pressing
        householdId={householdId}
        pressing={pressing}
        verdict={t(`home.headline.${due.period}`, { count: due.count })}
      />
      <CookTonight householdId={householdId} />
    </>
  );
}

function Card({
  title,
  count,
  verdict,
  after,
  children,
}: {
  title?: string;
  count?: number;
  verdict: string;
  /** Sheets of the rows, outside the surface that clips them. */
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="stock-section">
      <div className="surface-group overflow-hidden">
        <div className="flex flex-col gap-0.5 px-3.5 pt-3 pb-2.5">
          {title && (
            <h2 className="section-label flex items-center justify-between gap-2">
              {title}
              {count !== undefined && (
                <>
                  <span className="sr-only"> · </span>
                  <CountChip count={count} />
                </>
              )}
            </h2>
          )}
          {title ? (
            <p className="m-0 text-lead font-extrabold leading-snug text-ink">{verdict}</p>
          ) : (
            <h2 className="m-0 text-lead font-extrabold leading-snug text-ink">{verdict}</h2>
          )}
        </div>
        {children}
      </div>
      {after}
    </section>
  );
}

function Pressing({
  householdId,
  pressing,
  verdict,
}: {
  householdId: string;
  pressing: StockItem[];
  verdict: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const lots = useLotSheets(householdId, pressing);
  const narrow = previewCount(pressing.length, ROWS.narrow);
  const wide = previewCount(pressing.length, ROWS.wide);
  // The fold is the stylesheet's, so the page is right before any script has measured it.
  const folded = (index: number) =>
    expanded || index < narrow ? "" : index < wide ? "max-md:hidden" : "hidden";
  return (
    <Card title={t("home.eatSoon")} count={pressing.length} verdict={verdict} after={lots.sheets}>
      {pressing.map((item, index) => (
        <StockCard
          key={item.id}
          householdId={householdId}
          item={item}
          className={folded(index)}
          onSelect={(view) => lots.open(item, view)}
        />
      ))}
      {narrow < pressing.length && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={`pressable action-text w-full rounded-none border-divider border-t focus-visible:-outline-offset-4 ${wide < pressing.length ? "" : "md:hidden"}`}
        >
          {expanded ? t("home.less") : t("home.showAll", { count: pressing.length })}
          <Icon name={expanded ? "chevronUp" : "chevronDown"} size={16} />
        </button>
      )}
    </Card>
  );
}

function Next({ householdId, lot }: { householdId: string; lot: StockItem }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const language = useLanguage();
  if (!lot.expiresOn) return null;
  return (
    <Link
      to="/h/$householdId/inventory"
      params={{ householdId }}
      search={{ place: lot.location.id }}
      className="pressable flex min-h-14 items-center gap-3 border-divider border-t px-3.5 py-2 text-sm font-bold text-ink no-underline max-[20rem]:flex-wrap max-[20rem]:justify-end focus-visible:-outline-offset-4 pointer-hover:bg-chip"
    >
      <Icon name="calendar" size={20} className="shrink-0 text-brand-ink" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] max-[20rem]:basis-40">
        <span className="block text-xs font-semibold text-ink-2">{t("home.nextDate")}</span>
        {lotName(lot, lot.variant)}
      </span>
      <span className="shrink-0 font-extrabold text-ink-2">
        {lot.estimated && "~ "}
        {formatDayMonth(lot.expiresOn, language)}
      </span>
      <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
    </Link>
  );
}
