import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_UNITS } from "../data/apply";
import { setLevelCommand, takeOutCommand } from "../data/commands";
import { useCommands } from "../data/queries";
import { Icon } from "../ui/Icon";
import { MoveSheet, useCanMove } from "../ui/MoveSheet";
import { formatDayMonth, isLiquid, type Level, relativeDay, type StockItem } from "../ui/model";
import { individualUnits, tracksWholePacks } from "../ui/packQuantities";
import { Avatar, ExpiryStack, LevelBars, useLanguage, useLotName, useToday } from "../ui/parts";
import { Stepper } from "../ui/Stepper";
import { canOpen, countLabel, type StockAction, useStockAction } from "../ui/StockCard";
import { asksHowMany, packRemovalOptions, type TakeOut } from "../ui/TakeOutSheet";

import { useUndoable } from "../ui/toast";
import { VariantSheet } from "../ui/VariantSheet";
import { DisclosurePanel } from "./Disclosure";
import { QuantitySheet } from "./QuantitySheet";

const LEVELS: Level[] = ["low", "half", "full"];

export function Batch({ lot, householdId }: { lot: StockItem; householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const lotName = useLotName();
  const { send } = useCommands(householdId);
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [naming, setNaming] = useState(false);
  const [inlineAction, setInlineAction] = useState<TakeOut | null>(null);
  const [shownInlineAction, setShownInlineAction] = useState<TakeOut>("eaten");
  const [takeUnits, setTakeUnits] = useState(1);
  const canMove = useCanMove(householdId);

  const stockAction = useStockAction(householdId);
  const undoable = useUndoable(householdId);
  const wholePack = tracksWholePacks(lot);
  const unitTotal = individualUnits(lot);

  const act = (action: StockAction) => {
    if (asksHowMany(lot, action)) {
      if (inlineAction === action) {
        setInlineAction(null);
      } else {
        setTakeUnits(1);
        setShownInlineAction(action);
        setInlineAction(action);
      }
      return;
    }
    setInlineAction(null);
    stockAction(lot, action);
  };
  const submitInline = (count: number) => {
    if (!inlineAction) return;
    const action = inlineAction;
    setInlineAction(null);
    if (wholePack) {
      const commands = [];
      for (let remaining = count; remaining > 0; remaining -= MAX_UNITS) {
        const command = takeOutCommand(lot, action, Math.min(remaining, MAX_UNITS));
        if (command.type === "use_up" || command.type === "discard") {
          commands.push({ ...command, bottle_pack_size: lot.packSize });
        }
      }
      if (commands.length === 1 && commands[0]) {
        undoable(
          commands[0],
          t(isLiquid(lot) ? "detail.bottlesRemoved" : "detail.unitsRemoved", { count }),
        );
      } else send(...commands);
    } else stockAction(lot, action, count);
  };

  const addedLabel = (
    <span className="flex min-w-0 items-center gap-1.5 truncate">
      {t("detail.added", { when: formatDayMonth(lot.addedOn, language) })}
      {lot.addedBy && <Avatar member={lot.addedBy} size={18} />}
    </span>
  );

  const liquid = isLiquid(lot);
  const hasLevel = lot.openedOn !== null || (!lot.counted && !wholePack);

  return (
    <article className="flex flex-col gap-2.5 rounded-[18px] bg-card p-3.5">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h2 className="m-0 min-w-0 flex-1 text-[22px] font-extrabold leading-tight text-ink">
          <button
            type="button"
            onClick={() => setNaming(true)}
            aria-label={t("variant.change")}
            className="pressable -my-2 min-h-11 max-w-full break-words rounded-lg text-left"
          >
            {lot.variant || lotName(lot, null)}
          </button>
        </h2>
        <button
          type="button"
          onClick={() => setMoving(true)}
          disabled={!canMove}
          aria-label={t("detail.moveLabel", { place: lot.location.name })}
          className="pressable -my-2 flex min-h-11 shrink-0 items-center gap-1 rounded-lg text-xs font-semibold text-ink-2"
        >
          <Icon name="box" size={13} />
          {lot.location.name}
          {canMove && <Icon name="chevronDown" size={13} />}
        </button>
      </div>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-label={t("detail.adjustQuantity", { name: lotName(lot, lot.variant) })}
          aria-haspopup="dialog"
          onClick={() => setEditing(true)}
          className="pressable -my-1 flex min-h-11 min-w-0 items-center rounded-xl text-left"
        >
          <span className="inline-flex flex-wrap items-center gap-1.5 text-[22px] font-extrabold leading-tight text-ink tabular-nums">
            {!lot.counted && <Icon name="pack" size={18} />}
            {lot.counted
              ? !lot.homemade && (lot.packSize ?? 1) > 1
                ? t(liquid ? "detail.bottlePack" : "detail.unitPack", {
                    count: lot.units,
                    size: lot.packSize ?? 1,
                  })
                : countLabel(t, lot)
              : lot.packSize != null && lot.packSize > 1
                ? lot.missingBottles
                  ? `${lot.units - 1 ? `${lot.units - 1} + ` : ""}${lot.packSize - lot.missingBottles}/${lot.packSize}`
                  : `${lot.units} × ${lot.packSize}`
                : `×${lot.units}`}
            {lot.counted && lot.homemade && lot.packSize != null && lot.packSize > 1 && (
              <span className="inline-flex items-center gap-0.5 text-ink-3">
                (<Icon name="pack" size={12} />
                {lot.packSize})
              </span>
            )}
            <Icon name="pencil" size={13} className="text-brand-ink" />
          </span>
        </button>
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-haspopup="dialog"
          aria-label={t("detail.changeDate")}
          className="pressable -my-1 flex min-h-11 shrink-0 items-center rounded-xl"
        >
          <ExpiryStack item={lot} />
        </button>
      </div>

      {moving && (
        <MoveSheet householdId={householdId} item={lot} onClose={() => setMoving(false)} />
      )}
      {naming && (
        <VariantSheet householdId={householdId} item={lot} onClose={() => setNaming(false)} />
      )}
      {editing && (
        <QuantitySheet
          key={lot.units}
          lot={lot}
          onClose={() => setEditing(false)}
          householdId={householdId}
        />
      )}

      {hasLevel && (
        <fieldset
          aria-label={t(liquid ? "detail.openBottle" : "detail.levelLabel")}
          className="m-0 min-w-0 border-0 flex gap-1 rounded-[14px] bg-track p-1"
        >
          {liquid && (
            <span className="flex items-center px-1 text-xs font-semibold text-ink-2">
              {t("detail.openBottle")}
            </span>
          )}
          {LEVELS.map((level) => {
            const on = lot.level === level;
            return (
              <button
                key={level}
                type="button"
                aria-pressed={on}
                onClick={() => send(setLevelCommand(lot, level))}
                className={`pressable flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[11px] text-sm font-bold ${on ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
              >
                <LevelBars level={level} />
                {t(`levelShort.${level}`)}
              </button>
            );
          })}
        </fieldset>
      )}

      {!liquid && !lot.counted && lot.openedOn && (
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-3">
          <Icon name="opened" size={14} />
          {t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })}
        </div>
      )}

      <div>
        <div className="flex items-stretch gap-2">
          <div className="flex min-w-0 flex-1 overflow-hidden rounded-xl bg-brand-soft text-brand-ink">
            <button
              type="button"
              onClick={() => act("eaten")}
              className="pressable flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 px-3 text-sm font-extrabold"
            >
              <Icon
                name={
                  liquid ? (lot.counted ? "drink" : "drinkPack") : lot.counted ? "utensils" : "pack"
                }
                size={18}
              />
              {t(liquid ? "actions.drunk" : "actions.eaten")}
            </button>
            {wholePack && (
              <button
                type="button"
                aria-label={t(liquid ? "detail.removeBottles" : "detail.removeUnits")}
                title={t(liquid ? "detail.removeBottles" : "detail.removeUnits")}
                aria-expanded={inlineAction !== null}
                onClick={() => {
                  setTakeUnits(1);
                  setShownInlineAction("eaten");
                  setInlineAction((current) => (current !== null ? null : "eaten"));
                }}
                className={`pressable flex min-h-11 w-11 shrink-0 items-center justify-center border-l border-brand-ink/15 ${inlineAction !== null ? "bg-brand-ink text-canvas" : ""}`}
              >
                <Icon name={liquid ? "drink" : "utensils"} size={17} />
              </button>
            )}
          </div>
          <button
            type="button"
            aria-label={lot.openedOn ? t("actions.open") : t("detail.markOpened")}
            title={lot.openedOn ? t("actions.open") : t("detail.markOpened")}
            disabled={!canOpen(lot)}
            onClick={() => act("open")}
            className="pressable flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-track px-2.5 text-xs font-bold text-ink-2 disabled:opacity-60"
          >
            <Icon name="opened" size={17} />
            {t(lot.openedOn ? "actions.open" : "detail.openAction")}
          </button>
          <button
            type="button"
            aria-label={t("actions.discarded")}
            title={t("actions.discarded")}
            onClick={() => act("discarded")}
            className="pressable flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 enabled:pointer-hover:bg-track"
          >
            <Icon name="bin" size={18} />
          </button>
        </div>

        <DisclosurePanel open={inlineAction !== null}>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-track p-2">
            {wholePack && (
              <span className="text-xs font-bold text-ink-2">
                {t(liquid ? "detail.bottles" : "detail.units")}
              </span>
            )}
            <Stepper
              size="compact"
              value={Math.min(takeUnits, unitTotal)}
              onChange={setTakeUnits}
              max={unitTotal}
              fewer={t("add.fewer")}
              more={t("add.more")}
            />
            <div className="flex flex-wrap items-center gap-1">
              {packRemovalOptions({ ...lot, units: unitTotal }).map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-label={t("takeOut.packLabel", { count: size })}
                  onClick={() => submitInline(size)}
                  className="pressable h-10 shrink-0 whitespace-nowrap rounded-[11px] bg-card px-2.5 text-sm font-extrabold text-brand-ink tabular-nums"
                >
                  {t("takeOut.pack", { count: size })}
                </button>
              ))}
              <button
                type="button"
                onClick={() => submitInline(unitTotal)}
                className="pressable h-10 shrink-0 whitespace-nowrap rounded-[11px] bg-card px-2.5 text-sm font-extrabold text-brand-ink tabular-nums"
              >
                {t("takeOut.all", { count: unitTotal })}
              </button>
              <button
                type="button"
                aria-label={t(
                  shownInlineAction === "eaten" && isLiquid(lot)
                    ? "actions.drunk"
                    : `actions.${shownInlineAction}`,
                )}
                onClick={() => submitInline(Math.min(takeUnits, unitTotal))}
                className={`pressable flex h-10 shrink-0 items-center justify-center rounded-[11px] px-3 text-sm font-extrabold text-white ${
                  shownInlineAction === "eaten" ? "bg-act-eaten" : "bg-act-thrown"
                }`}
              >
                <Icon name="check" size={18} />
              </button>
            </div>
          </div>
        </DisclosurePanel>
      </div>

      <div className="pt-0.5 text-xs font-medium text-ink-2">{addedLabel}</div>
    </article>
  );
}
