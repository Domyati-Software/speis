import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { Icon } from "../ui/Icon";
import type { RescuedFood } from "../ui/rescued";
import { monthlyCard, type ShareCard } from "./cards";
import { ShareCardSheet } from "./ShareCardSheet";

/** Shares what a period saved as a card. Sits on a dark `surface-report`, and waits until the
 * report and the foods in it are there. */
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
