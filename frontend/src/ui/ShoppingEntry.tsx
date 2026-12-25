import { useTranslation } from "react-i18next";
import { shoppingCheckCommand, shoppingClaimCommand } from "../data/commands";
import { useCommands, useFoodMap } from "../data/queries";
import { haptic } from "./haptics";
import type { Member, ShoppingItem } from "./model";
import { Avatar } from "./parts";

/** What a row of the shopping list needs, however large it is drawn. */
export function useShoppingEntry(
  householdId: string,
  item: ShoppingItem,
  onTicked: (id: string) => void,
) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const food = useFoodMap(householdId)?.get(item.foodId ?? "");
  const amount = item.units > 1 ? `${item.name}×${item.units}` : item.name;
  return {
    food,
    label: item.source === "auto" ? t("shopping.autoEntry", { name: amount }) : amount,
    toggle: () => {
      send(shoppingCheckCommand(item, !item.checked));
      if (item.checked) return;
      haptic();
      onTicked(item.id);
    },
  };
}

export function ClaimedBy({ member }: { member: Member }) {
  const { t } = useTranslation();
  return (
    <span
      data-hue={member.hue}
      className="mt-0.5 flex items-center gap-1.5 text-note font-extrabold text-[var(--af)]"
    >
      <Avatar member={member} size={16} />
      {member.isYou ? t("shopping.claim.you") : t("shopping.claim.other", { name: member.name })}
    </span>
  );
}

/** "Ich hole das", and the way back for whoever said it. */
export function ClaimButton({
  item,
  householdId,
  className,
}: {
  item: ShoppingItem;
  householdId: string;
  className: string;
}) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  if (item.checked) return null;
  if (!item.claimedBy) {
    return (
      <button
        type="button"
        aria-label={t("shopping.claim.takeLabel", { name: item.name })}
        onClick={() => send(shoppingClaimCommand(item, true))}
        className={`pressable action-outline action-inline whitespace-nowrap ${className}`}
      >
        {t("shopping.claim.take")}
      </button>
    );
  }
  if (!item.claimedBy.isYou) return null;
  return (
    <button
      type="button"
      aria-label={t("shopping.claim.releaseLabel", { name: item.name })}
      onClick={() => send(shoppingClaimCommand(item, false))}
      data-tone="quiet"
      className={`pressable action-text whitespace-nowrap text-note ${className}`}
    >
      {t("shopping.claim.release")}
    </button>
  );
}
