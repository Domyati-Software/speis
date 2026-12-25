import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AssistantPromo } from "../ui/AssistantPromo";
import { FirstCheck } from "../ui/FirstCheck";
import { Icon } from "../ui/Icon";
import { type Figures, type Household, recapMonth, type StockItem } from "../ui/model";
import { useToday } from "../ui/parts";
import { ReminderCard } from "../ui/ReminderCard";
import { offersCheck } from "../ui/reminderCardState";
import { useDismissed } from "../ui/useDismissed";
import { MonthRecap } from "./MonthRecap";

/**
 * Home's one offer. Last month's recap leads in the first days of a month, as the only offer that
 * runs out. The reminder and the first check follow, then the invitation, then the assistant.
 * Closing one leaves the place empty for this visit, so nothing moves under the finger.
 */
export function Offers({
  household,
  figures,
  stock,
}: {
  household: Household;
  figures: Figures | undefined;
  stock: readonly StockItem[];
}) {
  const { t } = useTranslation();
  const householdId = household.id;
  const [closed, setClosed] = useState(false);
  const [dismissed, dismissInvite] = useDismissed(`speis:inviteDismissed:${householdId}`);
  const today = useToday();
  // The key names the running month without a leading zero, as phones already stored it.
  const [year, month] = today.split("-").map(Number);
  const [recapDismissed, dismissRecap] = useDismissed(
    `speis:recapDismissed:${householdId}:${year}-${month}`,
  );
  if (closed) return null;
  const close = () => setClosed(true);

  const lastMonth = recapDismissed ? null : recapMonth(figures?.impactLastMonth, today);
  if (lastMonth && figures)
    return (
      <MonthRecap
        householdId={householdId}
        month={lastMonth}
        impact={figures.impactLastMonth}
        onDismiss={() => {
          dismissRecap();
          close();
        }}
      />
    );

  const fallback =
    household.needsInvite && !dismissed ? (
      <div className="flex items-center rounded-2xl bg-brand-soft px-1 text-brand-ink">
        <Link
          to="/h/$householdId/guide"
          params={{ householdId }}
          search={{ topic: "invite" }}
          className="pressable action-secondary action-compact flex-1"
        >
          <Icon name="people" size={20} />
          {t("household.invite")}
        </Link>
        <button
          type="button"
          aria-label={t("home.dismissInvite")}
          className="pressable icon-button"
          onClick={() => {
            dismissInvite();
            close();
          }}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    ) : (
      <AssistantPromo householdId={householdId} placement="home" onClose={close} />
    );

  return (
    <ReminderCard
      householdId={householdId}
      stock={stock}
      extra={(card) =>
        offersCheck(card) && <FirstCheck householdId={householdId} stock={stock} place="card" />
      }
      otherwise={
        <FirstCheck householdId={householdId} stock={stock} place="home" otherwise={fallback} />
      }
    />
  );
}
