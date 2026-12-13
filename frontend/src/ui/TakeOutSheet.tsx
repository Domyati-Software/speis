import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { Stepper } from "../recipes/CookSheet";
import { Icon } from "./Icon";
import type { StockItem } from "./model";
import { useLotName } from "./parts";
import { type StockAction, useStockAction } from "./StockCard";

export type TakeOut = "eaten" | "discarded";

/** Eaten or thrown away asks how many when the lot counts pieces or portions and has a few. */
export function asksHowMany(item: StockItem, action: string): action is TakeOut {
  return item.counted && item.units > 1 && (action === "eaten" || action === "discarded");
}

/**
 * `useStockAction` that first asks how many when the lot counts pieces. Render `sheet` once
 * next to the cards.
 */
export function useTakeOut(householdId: string) {
  const stockAction = useStockAction(householdId);
  const [takingOut, setTakingOut] = useState<{ item: StockItem; action: TakeOut } | null>(null);
  const act = (item: StockItem, action: StockAction, units?: number) =>
    units === undefined && asksHowMany(item, action)
      ? setTakingOut({ item, action })
      : stockAction(item, action, units);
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

/** "How many did you eat?": takes some pieces of one lot, one by default. */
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
  const take = (count: number) => {
    onClose();
    onTake(count);
  };

  return (
    <Sheet label={t(`takeOut.${action}`)} onClose={onClose}>
      <div className="flex flex-col gap-[13px] overflow-y-auto">
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">{t(`takeOut.${action}`)}</h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {name} · {item.location.name} · {t("takeOut.left", { count: item.units })}
          </p>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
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
        <button
          type="button"
          onClick={() => take(units)}
          className={`pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] text-[17px] font-extrabold text-white ${action === "eaten" ? "bg-act-eaten" : "bg-act-thrown"}`}
        >
          <Icon name={action === "eaten" ? "check" : "bin"} size={22} />
          {t(`actions.${action}`)}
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
