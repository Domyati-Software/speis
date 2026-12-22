import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { MAX_UNITS } from "../data/apply";
import {
  checkStockCommand,
  lotEdit,
  type RemovalOutcome,
  setExpiryCommand,
  setPackSizeCommand,
} from "../data/commands";
import { useCommands } from "../data/queries";
import { Icon, type IconName } from "../ui/Icon";
import { isLiquid, type StockItem, UNEXPLAINED } from "../ui/model";
import {
  canEditLotPackSize,
  consumeIcon,
  individualUnits,
  quickPackSteps,
  tracksWholePacks,
} from "../ui/packQuantities";
import { ExpiryStack, PrimaryButton, useLotName } from "../ui/parts";
import { type DateChoice, SetDateSheet } from "../ui/SetDateSheet";
import { SplitQuantities } from "../ui/SplitQuantities";
import { Stepper } from "../ui/Stepper";
import { countLabel, partName } from "../ui/StockCard";
import { useLearnedMessage, useUndoable } from "../ui/toast";

export function QuantitySheet({
  lot,
  onClose,
  householdId,
}: {
  lot: StockItem;
  onClose: () => void;
  householdId: string;
}) {
  const { send } = useCommands(householdId);
  const undoable = useUndoable(householdId);
  const learned = useLearnedMessage(householdId);
  const { t } = useTranslation();
  const name = useLotName()(lot, lot.variant);
  const [total, setTotal] = useState(lot.units);
  const [editingDate, setEditingDate] = useState(false);
  const [date, setDate] = useState<DateChoice | null>(null);
  const initialPackSize = lot.packSize ?? 1;
  const [packSize, setPackSize] = useState(initialPackSize);
  const wholePack = tracksWholePacks(lot);
  const canEditPackSize = canEditLotPackSize(lot);
  const packChanged = canEditPackSize && packSize !== initialPackSize;
  const change = total - lot.units;
  const [eaten, setEaten] = useState<number | null>(null);
  const removed = -change;
  const dirty = change !== 0 || packChanged || date !== null;
  function savedMessage(
    outcome: RemovalOutcome,
    expiry: ReturnType<typeof setExpiryCommand> | null,
  ): string | null {
    if (change > 0) return t("detail.addedMore", { name, count: change });
    if (change < 0) {
      return typeof outcome === "object"
        ? t("flows.waste.headline", { eaten: outcome.eaten, thrown: removed - outcome.eaten })
        : t(`actions.done.${outcome}`, { name: removed > 1 ? `${name} ×${removed}` : name });
    }
    if (!expiry) return null;
    return (
      learned(expiry, lot) ??
      t("flows.setDate.saved", { name: partName(name, lot, expiry.units ?? undefined) })
    );
  }
  function save(outcome: RemovalOutcome = "gone") {
    const expiry =
      date && total > 0
        ? setExpiryCommand(lot, date.expiresOn, date.dateKind, {
            units: Math.min(date.units ?? total, total),
          })
        : null;
    const command = {
      ...checkStockCommand(lot.foodId, [lotEdit(lot, total, outcome)]),
      expiry,
      pack: packChanged ? setPackSizeCommand(lot.foodId, packSize, lot.variant, true) : null,
    };
    // One command carries the count, the date and the pack size, so one undo takes all back.
    const message = savedMessage(outcome, expiry);
    onClose();
    if (message) undoable(command, message);
    else send(command);
  }

  if (editingDate) {
    return (
      <SetDateSheet
        saveLabel={t("detail.useDate")}
        name={`${name} · ${lot.location.name}`}
        current={date ?? lot}
        estimate={!date && lot.estimated ? UNEXPLAINED : null}
        units={total}
        onClose={() => setEditingDate(false)}
        onSave={(choice) => {
          setEditingDate(false);
          setDate(choice);
        }}
      />
    );
  }

  return (
    <Sheet label={t("detail.quantityTitle")} onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          {eaten !== null && (
            <button
              type="button"
              aria-label={t("common.back")}
              onClick={() => setEaten(null)}
              className="pressable flex size-10 shrink-0 items-center justify-center rounded-full bg-track"
            >
              <Icon name="back" size={20} />
            </button>
          )}
          <div className="min-w-0">
            <h2 aria-live="polite" className="m-0 text-[21px] font-extrabold leading-tight">
              {eaten !== null
                ? t("detail.splitTitle", { count: removed })
                : change < 0
                  ? t("detail.whatHappened")
                  : t("detail.quantityTitle")}
            </h2>
            <p className="mt-1 mb-0 break-words text-sm font-semibold text-ink-2">
              {name} · {lot.location.name}
            </p>
          </div>
          {eaten !== null && (
            <span className="shrink-0 text-sm font-bold tabular-nums text-ink-2">
              {lot.units} → {total}
            </span>
          )}
        </div>
        {eaten !== null ? (
          <>
            <SplitQuantities removed={removed} eaten={eaten} onChange={setEaten} />
            <PrimaryButton icon="check" onClick={() => save({ eaten })}>
              {t("common.save")}
            </PrimaryButton>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-card px-3.5 py-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs font-bold text-ink-2">
                  {change < 0 ? t("detail.fewer", { count: -change }) : t("detail.batchTotal")}
                </span>
                <span className="inline-flex items-center gap-1 text-lg font-extrabold tabular-nums">
                  {change !== 0 && <span className="text-ink-2">{lot.units} → </span>}
                  {wholePack && <Icon name="pack" size={16} className="text-ink-2" />}
                  {wholePack
                    ? t("detail.packCount", { count: total })
                    : (countLabel(t, { ...lot, units: total }) ?? total)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {quickPackSteps(lot, total).map((size) => (
                  <button
                    key={size}
                    type="button"
                    aria-label={t("takeOut.packLabel", { count: size })}
                    onClick={() => setTotal((current) => Math.max(0, current - size))}
                    className="pressable min-h-11 rounded-full border-[1.5px] border-line bg-card px-3.5 text-base font-extrabold text-brand-ink tabular-nums"
                  >
                    {t("takeOut.pack", { count: size })}
                  </button>
                ))}
                <Stepper
                  value={total}
                  onChange={setTotal}
                  min={0}
                  max={lot.units + MAX_UNITS}
                  fewer={t("add.fewer")}
                  more={t("add.more")}
                  editable
                />
              </div>
            </div>
            {packChanged && wholePack && (
              <p className="m-0 text-sm text-ink-2">
                {t("detail.resizeHint", {
                  count: Math.ceil(
                    (change === 0 ? individualUnits(lot) : total * initialPackSize) / packSize,
                  ),
                })}
              </p>
            )}
            {canEditPackSize && (
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
                <span className="text-sm font-extrabold">{t("detail.packSize")}</span>
                <Stepper
                  value={packSize}
                  onChange={setPackSize}
                  fewer={t("detail.packFewer")}
                  more={t("detail.packMore")}
                  editable
                />
              </div>
            )}
            <button
              type="button"
              disabled={total === 0}
              onClick={() => setEditingDate(true)}
              className="pressable flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5 text-left"
            >
              <span className="inline-flex items-center gap-2 text-sm font-extrabold">
                <Icon name="calendar" size={16} className="text-ink-2" />
                {t("detail.changeDate")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ExpiryStack item={date ? { ...lot, ...date, estimated: false } : lot} />
                <Icon name="chevronRight" size={16} className="text-ink-2" />
              </span>
            </button>
            {change < 0 ? (
              <div className="flex min-h-14 gap-1.5">
                <ActionButton
                  icon={consumeIcon(lot)}
                  label={t(isLiquid(lot) ? "actions.drunk" : "actions.eaten")}
                  onClick={() => save("eaten")}
                />
                <ActionButton
                  icon="bin"
                  label={t("actions.discarded")}
                  onClick={() => save("discarded")}
                />
                {removed >= 2 && (
                  <ActionButton
                    icon="split"
                    label={t("detail.split")}
                    onClick={() => setEaten(removed - 1)}
                  />
                )}
                <ActionButton
                  icon="question"
                  label={t("actions.gone")}
                  onClick={() => save("gone")}
                />
              </div>
            ) : change > 0 ? (
              <PrimaryButton icon="plus" onClick={() => save()}>
                {t("detail.addAmount", {
                  amount: countLabel(t, { ...lot, units: change }) ?? change,
                })}
              </PrimaryButton>
            ) : dirty ? (
              <PrimaryButton icon="check" onClick={() => save()}>
                {t("common.save")}
              </PrimaryButton>
            ) : null}
          </>
        )}
        <button
          type="button"
          onClick={onClose}
          className="pressable min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t(dirty ? "common.cancel" : "common.done")}
        </button>
      </div>
    </Sheet>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable flex min-h-[58px] min-w-0 flex-1 flex-col items-center justify-start gap-1 rounded-[13px] border-[1.5px] border-transparent bg-track px-1 pt-2.5 pb-2 text-center text-xs font-bold leading-tight text-ink-2 enabled:active:bg-chip enabled:pointer-hover:border-ink-2/35 enabled:pointer-hover:bg-chip/60"
    >
      <Icon name={icon} size={20} />
      {label}
    </button>
  );
}
