import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useFoodMap, useHousehold, useStock } from "../data/queries";
import { skippedLotIds, smartQueue } from "./drift";
import { Icon } from "./Icon";
import { useToday } from "./parts";

export function FridgeCheckLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const locations = useHousehold(householdId).data?.locations ?? [];
  const today = useToday();
  if (!stock?.length) return null;
  const count = smartQueue(
    stock,
    foods ?? new Map(),
    locations,
    today,
    "smart",
    skippedLotIds(householdId, today),
  ).length;
  return (
    <Link
      to="/h/$householdId/check"
      params={{ householdId }}
      className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-soft px-3.5 text-sm font-extrabold text-brand-ink no-underline"
    >
      <Icon name="fridgeCheck" size={18} />
      {count > 0 ? `${t("check.title")} · ${count}` : t("check.title")}
    </Link>
  );
}
