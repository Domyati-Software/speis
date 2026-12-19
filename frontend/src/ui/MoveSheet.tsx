import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { moveCommand } from "../data/commands";
import { useHousehold } from "../data/queries";
import { FixLotSheet, useSourceLine } from "./FixSheet";
import { Icon } from "./Icon";
import type { Location, StockItem } from "./model";
import { useLotName, useToday } from "./parts";
import { Stepper } from "./Stepper";
import { partName } from "./StockCard";
import { useUndoable } from "./toast";
import { VariantSheet } from "./VariantSheet";

/** Whether there is anywhere to move to: a household with one place has nowhere. */
export function useCanMove(householdId: string): boolean {
  return (useHousehold(householdId).data?.locations.length ?? 0) > 1;
}

/** The lot sheet always has at least "Change variety", plus destinations or "Not this?". */
export function opensSheet(_canMove: boolean, _item: StockItem): boolean {
  return true;
}

/**
 * "Where does the Milch go?": moves some or all units of one lot to another place. A freezer
 * freezes it, so it gets a freezer date.
 */
export function MoveSheet({
  householdId,
  item,
  onClose,
}: {
  householdId: string;
  item: StockItem;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useLotName()(item, item.variant);
  const today = useToday();
  const undoable = useUndoable(householdId);
  const targets = (useHousehold(householdId).data?.locations ?? []).filter(
    (l) => l.id !== item.location.id,
  );
  const [units, setUnits] = useState(item.units);
  const [naming, setNaming] = useState(false);
  const [fixing, setFixing] = useState(false);
  const source = useSourceLine(householdId, item);
  const food = useLotName()(item, null);

  if (naming) return <VariantSheet householdId={householdId} item={item} onClose={onClose} />;
  if (fixing && item.source) {
    return (
      <FixLotSheet
        householdId={householdId}
        item={{ ...item, source: item.source }}
        onClose={onClose}
      />
    );
  }

  const moveTo = (to: Location) => {
    onClose();
    undoable(
      moveCommand(item, to, today, units),
      t("actions.done.move", {
        name: partName(name, item, units),
        place: to.name,
      }),
    );
  };

  const title = targets.length > 0 ? t("move.title", { name }) : name;

  return (
    <Sheet label={title} onClose={onClose}>
      <div className="flex flex-col gap-[13px] overflow-y-auto">
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">{title}</h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {t("move.now", { place: item.location.name })}
          </p>
        </div>
        {targets.length > 0 && item.units > 1 && (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
            <span className="text-base font-extrabold">{t("move.howMany")}</span>
            <Stepper
              value={units}
              onChange={setUnits}
              max={item.units}
              fewer={t("move.fewer")}
              more={t("move.more")}
            />
          </div>
        )}
        {targets.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {targets.map((location) => (
              <button
                key={location.id}
                type="button"
                onClick={() => moveTo(location)}
                className="pressable flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3.5 text-left text-base font-extrabold"
              >
                <Icon
                  name={location.kind === "freezer" ? "snow" : "box"}
                  className={location.kind === "freezer" ? "text-freeze-ink" : "text-ink-3"}
                />
                <span className="min-w-0 flex-1 break-words">{location.name}</span>
                <Icon name="chevronRight" className="text-ink-2" />
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => setNaming(true)}
          className="pressable flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3.5 text-left text-base font-extrabold"
        >
          <Icon name="pencil" className="text-ink-3" />
          <span className="min-w-0 flex-1 break-words">{t("variant.change")}</span>
          <span className="truncate text-sm font-semibold text-ink-2">{item.variant}</span>
          <Icon name="chevronRight" className="text-ink-2" />
        </button>
        {item.source && (
          <button
            type="button"
            onClick={() => setFixing(true)}
            className="pressable flex min-h-16 items-center gap-3 rounded-2xl bg-card px-3.5 py-2 text-left text-base font-extrabold"
          >
            <Icon
              name={item.source.source === "barcode" ? "barcode" : "receipt"}
              className="text-brand-ink"
            />
            <span className="min-w-0 flex-1">
              <span className="block break-words">{t("fix.notThis", { food })}</span>
              <span className="block truncate text-[13px] font-semibold text-ink-2">{source}</span>
            </span>
            <Icon name="chevronRight" className="text-ink-2" />
          </button>
        )}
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
