import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { Icon } from "./Icon";
import { isLiquid, type StockItem } from "./model";
import { useLotName } from "./parts";
import { Stepper } from "./Stepper";
import { type StockAction, useStockAction } from "./StockCard";

export type TakeOut = "eaten" | "discarded";

function candidatePackSizes(item: Pick<StockItem, "packSize" | "homemade" | "category">): number[] {
  if (item.homemade) return [];
  const sizes = new Set<number>();
  if (item.packSize != null && item.packSize > 1) {
    sizes.add(item.packSize);
    if (item.packSize === 6) sizes.add(12);
  }
  if (isLiquid(item)) {
    sizes.add(6);
    sizes.add(12);
  }
  return [...sizes].sort((a, b) => a - b);
}

export function packRemovalOptions(
  item: Pick<StockItem, "units" | "packSize" | "homemade" | "category">,
): number[] {
  return candidatePackSizes(item).filter((size) => size < item.units);
}

export function quickPackSteps(
  item: Pick<StockItem, "packSize" | "homemade" | "category">,
  total: number,
): number[] {
  return candidatePackSizes(item).filter((size) => size <= total);
}

export function asksHowMany(item: StockItem, action: string): action is TakeOut {
  if (action !== "eaten" && action !== "discarded") return false;
  return (item.counted && item.units > 1) || packRemovalOptions(item).length > 0;
}

/**
 * `useStockAction` that first asks how many when the lot counts pieces. Render `sheet` once
 * next to the cards.
 */
export function useTakeOut(householdId: string) {
  const stockAction = useStockAction(householdId);
  const [takingOut, setTakingOut] = useState<{ item: StockItem; action: TakeOut } | null>(null);
  const act = (item: StockItem, action: StockAction) =>
    asksHowMany(item, action) ? setTakingOut({ item, action }) : stockAction(item, action);
  const sheet = takingOut && (
    <TakeOutSheet
      item={takingOut.item}
      action={takingOut.action}
      onTake={(units) => stockAction(takingOut.item, takingOut.action, units)}
      onClose={() => setTakingOut(null)}
    />
  );
  return { act, sheet };
}

/** "How many did you eat?": takes some pieces or whole packs of one lot, one by default. */
export function TakeOutSheet({
  item,
  action,
  onTake,
  onClose,
}: {
  item: StockItem;
  action: TakeOut;
  onTake: (units: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useLotName()(item, item.variant);
  const [units, setUnits] = useState(1);
  const packs = packRemovalOptions(item);
  const liquid = action === "eaten" && isLiquid(item);
  const title = t(liquid ? "takeOut.drunk" : `takeOut.${action}`);
  const actionLabel = t(liquid ? "actions.drunk" : `actions.${action}`);
  const take = (count: number) => {
    onClose();
    onTake(count);
  };

  return (
    <Sheet label={title} onClose={onClose}>
      <div className="flex flex-col gap-[13px] overflow-y-auto">
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">{title}</h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {name} · {item.location.name} · {t("takeOut.left", { count: item.units })}
          </p>
        </div>
        <div className="flex flex-col gap-2.5 rounded-2xl bg-card px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => take(item.units)}
              className="pressable min-h-11 rounded-full border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-brand-ink"
            >
              {t("takeOut.all", { count: item.units })}
            </button>
            <Stepper
              value={units}
              onChange={setUnits}
              max={item.units}
              fewer={t("add.fewer")}
              more={t("add.more")}
            />
          </div>
          {packs.length > 0 && (
            <div className="flex flex-wrap gap-2 border-divider border-t pt-2.5">
              {packs.map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-label={t("takeOut.packLabel", { count: size })}
                  onClick={() => take(size)}
                  className="pressable min-h-11 flex-1 rounded-full border-[1.5px] border-line bg-card px-3.5 text-base font-extrabold text-brand-ink tabular-nums"
                >
                  {t("takeOut.pack", { count: size })}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => take(units)}
          className={`pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] text-[17px] font-extrabold text-white ${action === "eaten" ? "bg-act-eaten" : "bg-act-thrown"}`}
        >
          <Icon name={action === "eaten" ? "utensils" : "bin"} size={22} />
          {actionLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="-mt-1 -mb-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
