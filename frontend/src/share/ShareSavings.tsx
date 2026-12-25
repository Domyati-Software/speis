import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { useFoodMap, useImpact } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { IsoDate } from "../ui/model";
import type { RescuedFood } from "../ui/rescued";
import { monthlyCard, type ShareCard } from "./cards";
import { ShareCardSheet } from "./ShareCardSheet";

/** Shares what a period saved as a card. Sits on a dark `surface-report`, waits until the report
 * and the foods in it are there, and is gone when the report has nothing to share. */
export function ShareSavings({
  report,
  foods,
}: {
  report: components["schemas"]["ImpactReport"] | undefined;
  foods: ReadonlyMap<string, RescuedFood["food"]> | undefined;
}) {
  const { t } = useTranslation();
  // The card as it was when the sheet opened: a report that loads again does not redraw it.
  const [card, setCard] = useState<ShareCard | null>(null);
  if (report?.rescued_items === 0 && !card) return null;
  return (
    <>
      <button
        type="button"
        disabled={!report || !foods}
        onClick={() => report && foods && setCard(monthlyCard(report, foods))}
        className="pressable action-inline mt-1 inline-flex items-center justify-center self-start bg-white/15 font-extrabold text-white disabled:opacity-60"
      >
        <Icon name="share" size={18} />
        {t("shareCard.share")}
      </button>
      {card && (
        <ShareCardSheet
          card={card}
          title={t("shareCard.monthly.title")}
          onClose={() => setCard(null)}
        />
      )}
    </>
  );
}

/** The share action of the recap, which knows only the euro total of `month`. The card needs the
 * whole report. */
export function ShareLastMonth({ householdId, month }: { householdId: string; month: IsoDate }) {
  const report = useImpact(householdId, "month", month).data;
  return <ShareSavings report={report} foods={useFoodMap(householdId)} />;
}
