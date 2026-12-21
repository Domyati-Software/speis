import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { MAX_UNITS } from "../data/apply";
import {
  checkStockCommand,
  lotEdit,
  type RemovalOutcome,
  setExpiryCommand,
  setLevelCommand,
  setPackSizeCommand,
} from "../data/commands";
import { useCommands } from "../data/queries";
import { FixLotSheet, useSourceLine } from "../ui/FixSheet";
import { Icon, type IconName } from "../ui/Icon";
import { MoveSheet, useCanMove } from "../ui/MoveSheet";
import {
  formatDayMonth,
  isLiquid,
  type Level,
  relativeDay,
  type StockItem,
  UNEXPLAINED,
} from "../ui/model";
import {
  Avatar,
  ExpiryStack,
  LevelBars,
  PrimaryButton,
  useLanguage,
  useLotName,
  useToday,
} from "../ui/parts";
import { SetDateSheet } from "../ui/SetDateSheet";
import { SplitQuantities } from "../ui/SplitQuantities";
import { Stepper } from "../ui/Stepper";
import { canOpen, countLabel, partName, type StockAction, useStockAction } from "../ui/StockCard";
import { asksHowMany, packRemovalOptions, quickPackSteps, type TakeOut } from "../ui/TakeOutSheet";
import { useLearnedMessage, useUndoable } from "../ui/toast";
import { VariantSheet } from "../ui/VariantSheet";
import { DisclosurePanel } from "./Disclosure";

const LEVELS: Level[] = ["low", "half", "full"];

export function Batch({ lot, householdId }: { lot: StockItem; householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const lotName = useLotName();
  const { send } = useCommands(householdId);
  const undoable = useUndoable(householdId);
  const learned = useLearnedMessage(householdId);
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [naming, setNaming] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [details, setDetails] = useState(false);
  const [inlineAction, setInlineAction] = useState<TakeOut | null>(null);
  const [shownInlineAction, setShownInlineAction] = useState<TakeOut>("eaten");
  const [takeUnits, setTakeUnits] = useState(1);
  const canMove = useCanMove(householdId);
  const source = useSourceLine(householdId, lot);

  const stockAction = useStockAction(householdId);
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
    stockAction(lot, action, count);
  };

  const hasDetails =
    !lot.variant ||
    Boolean(lot.source) ||
    (!lot.counted && !lot.openedOn) ||
    lot.estimated ||
    lot.confirmedOn !== lot.addedOn;

  const addedLabel = (
    <span className="flex min-w-0 items-center gap-1.5 truncate">
      {t("detail.added", { when: formatDayMonth(lot.addedOn, language) })}
      {lot.addedBy && <Avatar member={lot.addedBy} size={18} />}
    </span>
  );

  const hasLevel = !lot.counted && !(lot.packSize != null && lot.packSize > 1);

  return (
    <article className="flex flex-col gap-3 rounded-[18px] bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <h2 className="m-0 min-w-0 text-base font-extrabold max-[360px]:text-sm">
            <button
              type="button"
              onClick={() => setMoving(true)}
              disabled={!canMove}
              aria-label={t("detail.moveLabel", { place: lot.location.name })}
              className="pressable -my-2 -ml-1 inline-flex min-h-11 items-center gap-1 rounded-xl px-1 text-left"
            >
              <span className="break-words">{lot.location.name}</span>
              {canMove && <Icon name="chevronDown" size={16} className="text-ink-2" />}
            </button>
          </h2>
          {lot.variant && (
            <button
              type="button"
              onClick={() => setNaming(true)}
              aria-label={t("variant.change")}
              className="pressable -my-2 flex min-h-11 items-center rounded-full"
            >
              <span className="inline-flex items-center rounded-full bg-chip px-2.5 py-1 text-[13px] font-extrabold text-chip-ink">
                {lot.variant}
              </span>
            </button>
          )}
          <button
            type="button"
            aria-label={t("detail.adjustQuantity", { name: lotName(lot, lot.variant) })}
            aria-haspopup="dialog"
            onClick={() => setEditing(true)}
            className="pressable -my-2 flex min-h-11 items-center rounded-full"
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-track py-1 pr-1.5 pl-2.5 text-[13px] font-bold text-ink-2 tabular-nums">
              {!lot.counted && <Icon name="pack" size={13} />}
              {lot.counted
                ? countLabel(t, lot)
                : lot.packSize != null && lot.packSize > 1
                  ? `${lot.units} × ${lot.packSize}`
                  : `×${lot.units}`}
              {lot.counted && lot.packSize != null && lot.packSize > 1 && (
                <span className="inline-flex items-center gap-0.5 text-ink-3">
                  (<Icon name="pack" size={12} />
                  {lot.packSize})
                </span>
              )}
              <Icon name="plusMinus" size={14} className="text-brand-ink" />
            </span>
          </button>
        </div>
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-haspopup="dialog"
          aria-label={t("detail.changeDate")}
          className="pressable -my-2 flex min-h-11 items-center gap-1 rounded-xl"
        >
          <ExpiryStack item={lot} />
          <Icon name="pencil" size={16} className="text-ink-2" />
        </button>
      </div>

      {moving && (
        <MoveSheet householdId={householdId} item={lot} onClose={() => setMoving(false)} />
      )}
      {naming && (
        <VariantSheet householdId={householdId} item={lot} onClose={() => setNaming(false)} />
      )}
      {fixing && lot.source && (
        <FixLotSheet
          householdId={householdId}
          item={{ ...lot, source: lot.source }}
          onClose={() => setFixing(false)}
        />
      )}

      {editing && (
        <QuantitySheet
          key={lot.units}
          lot={lot}
          onClose={() => setEditing(false)}
          householdId={householdId}
          onSaveDate={(choice) => {
            const command = setExpiryCommand(lot, choice.expiresOn, choice.dateKind, {
              units: choice.units,
            });
            undoable(
              command,
              learned(command, lot) ??
                t("flows.setDate.saved", {
                  name: partName(lotName(lot, lot.variant), lot, choice.units),
                }),
            );
          }}
        />
      )}

      {hasLevel && (
        <fieldset
          aria-label={t("detail.levelLabel")}
          className="m-0 min-w-0 border-0 flex gap-1 rounded-[14px] bg-track p-1"
        >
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

      {!lot.counted && lot.openedOn && (
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-3">
          <Icon name="opened" size={14} />
          {t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })}
        </div>
      )}

      <div className="flex gap-1.5">
        <ActionButton
          icon={
            isLiquid(lot)
              ? lot.counted
                ? "drink"
                : "drinkPack"
              : lot.counted
                ? "utensils"
                : "pack"
          }
          label={t(isLiquid(lot) ? "actions.drunk" : "actions.eaten")}
          active={inlineAction === "eaten"}
          onClick={() => act("eaten")}
        />
        <ActionButton
          icon="bin"
          label={t("actions.discarded")}
          active={inlineAction === "discarded"}
          onClick={() => act("discarded")}
        />
        <ActionButton
          icon="box"
          label={t("actions.move")}
          disabled={!canMove}
          onClick={() => setMoving(true)}
        />
        <ActionButton
          icon="opened"
          label={lot.openedOn ? t("actions.isOpen") : t("actions.open")}
          disabled={!canOpen(lot)}
          onClick={() => act("open")}
        />
      </div>

      <DisclosurePanel open={inlineAction !== null && lot.counted && lot.units > 1}>
        <div className="flex flex-nowrap items-center justify-between gap-1.5 rounded-[14px] bg-track p-1.5">
          <Stepper
            size="compact"
            value={Math.min(takeUnits, lot.units)}
            onChange={setTakeUnits}
            max={lot.units}
            fewer={t("add.fewer")}
            more={t("add.more")}
          />
          <div className="flex flex-nowrap items-center gap-1">
            {packRemovalOptions(lot).map((size) => (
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
              onClick={() => submitInline(lot.units)}
              className="pressable h-10 shrink-0 whitespace-nowrap rounded-[11px] bg-card px-2.5 text-sm font-extrabold text-brand-ink tabular-nums"
            >
              {t("takeOut.all", { count: lot.units })}
            </button>
            <button
              type="button"
              aria-label={t(
                shownInlineAction === "eaten" && isLiquid(lot)
                  ? "actions.drunk"
                  : `actions.${shownInlineAction}`,
              )}
              onClick={() => submitInline(Math.min(takeUnits, lot.units))}
              className={`pressable flex h-10 shrink-0 items-center justify-center rounded-[11px] px-3 text-sm font-extrabold text-white ${
                shownInlineAction === "eaten" ? "bg-act-eaten" : "bg-act-thrown"
              }`}
            >
              <Icon name="check" size={18} />
            </button>
          </div>
        </div>
      </DisclosurePanel>

      <div className="border-divider border-t pt-2.5">
        {hasDetails ? (
          <>
            <button
              type="button"
              aria-expanded={details}
              onClick={() => setDetails((was) => !was)}
              className="pressable -my-2 flex min-h-11 w-full items-center justify-between gap-2 text-[13px] font-semibold text-ink-2"
            >
              {addedLabel}
              <span className="inline-flex shrink-0 items-center gap-1 font-bold text-ink-3">
                {t("detail.details")}
                <Icon
                  name="chevronDown"
                  size={15}
                  className={`disclosure-chevron ${details ? "is-open" : ""}`}
                />
              </span>
            </button>
            <DisclosurePanel open={details}>
              <div className="flex flex-col gap-1.5 pt-2.5 text-[13px] font-semibold text-ink-3">
                {!lot.variant && (
                  <button
                    type="button"
                    onClick={() => setNaming(true)}
                    aria-label={t("variant.change")}
                    className="pressable -my-1.5 flex min-h-11 items-center gap-2 self-start rounded-lg text-left"
                  >
                    <Icon name="pencil" size={15} />
                    <span>{t("variant.none")}</span>
                    <span className="font-extrabold text-brand-ink">{t("variant.change")}</span>
                  </button>
                )}
                {lot.source && (
                  <span className="-my-1 flex min-h-8 items-center gap-2">
                    <Icon
                      name={lot.source.source === "barcode" ? "barcode" : "receipt"}
                      size={15}
                    />
                    <span className="min-w-0 flex-1 truncate">{source}</span>
                    <button
                      type="button"
                      onClick={() => setFixing(true)}
                      className="pressable -my-1.5 min-h-11 shrink-0 rounded-lg px-1 font-extrabold text-brand-ink"
                    >
                      {t("fix.notThis", { food: lotName(lot, null) })}
                    </button>
                  </span>
                )}
                {!lot.counted && !lot.openedOn && (
                  <span className="flex items-center gap-2">
                    <Icon name="sealed" size={15} />
                    {t("stock.sealed")}
                  </span>
                )}
                {lot.estimated && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="pressable -my-1.5 flex min-h-11 items-center gap-2 self-start rounded-lg text-left font-extrabold text-brand-ink"
                  >
                    <Icon name="calendar" size={15} />
                    {t(`flows.setDate.setPackageDate.${lot.dateKind}`)}
                  </button>
                )}
                {lot.confirmedOn !== lot.addedOn && (
                  <span className="flex items-center gap-2">
                    <Icon name="check" size={15} />
                    {t("detail.confirmed", {
                      when: relativeDay(lot.confirmedOn, today, t, language),
                    })}
                  </span>
                )}
              </div>
            </DisclosurePanel>
          </>
        ) : (
          <div className="flex items-center text-[13px] font-semibold text-ink-2">{addedLabel}</div>
        )}
      </div>
    </article>
  );
}

function QuantitySheet({
  lot,
  onClose,
  householdId,
  onSaveDate,
}: {
  lot: StockItem;
  onClose: () => void;
  householdId: string;
  onSaveDate: (choice: {
    expiresOn: StockItem["expiresOn"];
    dateKind: StockItem["dateKind"];
    units?: number;
  }) => void;
}) {
  const { send } = useCommands(householdId);
  const undoable = useUndoable(householdId);
  const { t } = useTranslation();
  const name = useLotName()(lot, lot.variant);
  const [total, setTotal] = useState(lot.units);
  const [editingDate, setEditingDate] = useState(false);
  const initialPackSize = lot.packSize ?? (isLiquid(lot) ? 6 : 1);
  const [packSize, setPackSize] = useState(initialPackSize);
  const canEditPackSize = !lot.homemade;
  const packChanged = canEditPackSize && packSize !== initialPackSize;
  const change = total - lot.units;
  const [eaten, setEaten] = useState<number | null>(null);
  const removed = -change;
  const commitPackSize = () => {
    if (packChanged) send(setPackSizeCommand(lot.foodId, packSize, lot.variant, true));
  };
  function close() {
    commitPackSize();
    onClose();
  }
  function save(outcome: RemovalOutcome = "gone") {
    commitPackSize();
    const command = checkStockCommand(lot.foodId, [lotEdit(lot, total, outcome)]);
    const message =
      change > 0
        ? t("detail.addedMore", { name, count: change })
        : typeof outcome === "object"
          ? t("flows.waste.headline", { eaten: outcome.eaten, thrown: removed - outcome.eaten })
          : t(`actions.done.${outcome === "eaten" && isLiquid(lot) ? "drunk" : outcome}`, {
              name: removed > 1 ? `${name} ×${removed}` : name,
            });
    onClose();
    undoable(command, message);
  }

  if (editingDate) {
    return (
      <SetDateSheet
        name={`${name} · ${lot.location.name}`}
        current={lot}
        estimate={lot.estimated ? UNEXPLAINED : null}
        units={lot.units}
        onClose={() => setEditingDate(false)}
        onSave={(choice) => {
          setEditingDate(false);
          commitPackSize();
          onClose();
          onSaveDate(choice);
        }}
      />
    );
  }

  return (
    <Sheet label={t("detail.quantityTitle")} onClose={close}>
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
                  {!lot.counted && <Icon name="pack" size={16} className="text-ink-2" />}
                  {countLabel(t, { ...lot, units: total }) ?? total}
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
              onClick={() => setEditingDate(true)}
              className="pressable flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5 text-left"
            >
              <span className="inline-flex items-center gap-2 text-sm font-extrabold">
                <Icon name="calendar" size={16} className="text-ink-2" />
                {t("detail.changeDate")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ExpiryStack item={lot} />
                <Icon name="chevronRight" size={16} className="text-ink-2" />
              </span>
            </button>
            {change < 0 ? (
              <div className="flex min-h-14 gap-1.5">
                <ActionButton
                  icon={
                    isLiquid(lot)
                      ? lot.counted
                        ? "drink"
                        : "drinkPack"
                      : lot.counted
                        ? "utensils"
                        : "pack"
                  }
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
            ) : null}
          </>
        )}
        <button
          type="button"
          onClick={change === 0 ? close : onClose}
          className="pressable min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t(change === 0 ? "common.done" : "common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  active = false,
  className = "",
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active || undefined}
      className={`pressable flex min-h-[58px] min-w-0 flex-1 flex-col items-center justify-start gap-1 rounded-[13px] border-[1.5px] px-1 pt-2.5 pb-2 text-center text-xs font-bold leading-tight disabled:border-transparent disabled:bg-track disabled:text-ink-2 ${
        active
          ? "border-brand bg-brand-soft text-brand-ink"
          : "border-line bg-card text-ink enabled:active:bg-chip enabled:pointer-hover:border-ink-2/35 enabled:pointer-hover:bg-chip/60"
      } ${className}`}
    >
      <Icon name={icon} size={20} />
      {label}
    </button>
  );
}
