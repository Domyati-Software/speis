import { useState } from "react";
import { useTranslation } from "react-i18next";
import { moveCommand } from "../data/commands";
import { useHousehold } from "../data/queries";
import { FixLotSheet, useSourceLine } from "./FixSheet";
import { Icon } from "./Icon";
import { nameIn } from "./messageName";
import type { Location, StockItem } from "./model";
import { useLotName, useToday } from "./parts";
import { Sheet } from "./Sheet";
import { Stepper } from "./Stepper";
import { partName } from "./StockCard";
import { useUndoable } from "./toast";
import { VariantSheet } from "./VariantSheet";

/** Whether there is anywhere to move to: a household with one place has nowhere. */
export function useCanMove(householdId: string): boolean {
  return (useHousehold(householdId).data?.locations.length ?? 0) > 1;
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
        name: partName(nameIn(name), item, units),
        place: nameIn(to.name),
      }),
    );
  };

  const title = targets.length > 0 ? t("move.title", { name }) : name;

  return (
    <Sheet title={title} subtitle={t("move.now", { place: item.location.name })} onClose={onClose}>
      <div className="flex flex-col gap-[13px] overflow-y-auto">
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
                className="pressable option-row"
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
        <button type="button" onClick={() => setNaming(true)} className="pressable option-row">
          <Icon name="pencil" className="text-ink-3" />
          <span className="min-w-0 flex-1 break-words">{t("variant.change")}</span>
          <span className="truncate text-sm font-semibold text-ink-2">{item.variant}</span>
          <Icon name="chevronRight" className="text-ink-2" />
        </button>
        {item.source && (
          <button type="button" onClick={() => setFixing(true)} className="pressable option-row">
            <Icon
              name={item.source.source === "barcode" ? "barcode" : "receipt"}
              className="text-brand-ink"
            />
            <span className="min-w-0 flex-1">
              <span className="block break-words">{t("fix.notThis", { food })}</span>
              <span className="block truncate text-note font-semibold text-ink-2">{source}</span>
            </span>
            <Icon name="chevronRight" className="text-ink-2" />
          </button>
        )}
      </div>
    </Sheet>
  );
}
