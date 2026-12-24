import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { ExpiredSheet } from "./ExpiredPrompt";
import { Icon } from "./Icon";
import { MoveSheet } from "./MoveSheet";
import { isExpired, type StockItem } from "./model";
import { consumeIcon, packRemovalOptions, tracksWholePacks } from "./packQuantities";
import { useToday } from "./parts";
import { Stepper } from "./Stepper";
import {
  canOpen,
  consumeLabel,
  countLabel,
  type StockAction,
  StockCard,
  StockIdentity,
  type StockView,
  type TakeOut,
  useStockAction,
} from "./StockCard";

/** Share a single set of stock, shopping and undo subscriptions across the date groups. */
export function useStockList(householdId: string) {
  const act = useStockAction(householdId);
  return (items: readonly StockItem[]) => (
    <div className="food-grid max-md:gap-0 max-md:overflow-hidden max-md:rounded-2xl max-md:border max-md:border-line">
      {items.map((item) => (
        <StockEntry key={item.id} item={item} householdId={householdId} act={act} />
      ))}
    </div>
  );
}

type Act = ReturnType<typeof useStockAction>;

/** One piece goes out at once; more than one first asks how many. */
function selectView(
  item: StockItem,
  action: StockView,
  act: Act,
  setView: (view: StockView | null) => void,
) {
  if ((action === "eaten" || action === "discarded") && item.units === 1) {
    setView(null);
    act(item, action, 1);
  } else setView(action);
}

// Keep the sheet with its live lot. A sync that removes the lot also dismisses the sheet.
function StockEntry({
  item,
  householdId,
  act,
}: {
  item: StockItem;
  householdId: string;
  act: Act;
}) {
  const [view, setView] = useState<StockView | null>(null);
  return (
    <>
      <StockCard
        householdId={householdId}
        item={item}
        onSelect={(action) => selectView(item, action, act, setView)}
      />
      <StockSheets householdId={householdId} item={item} view={view} act={act} onView={setView} />
    </>
  );
}

/**
 * The sheets that act on one lot: its menu, how many to take out, where to move it and what became
 * of it after its date. Every list of stock opens the same ones, so "…" means one thing.
 */
export function StockSheets({
  householdId,
  item,
  view,
  act,
  onView,
}: {
  householdId: string;
  item: StockItem;
  view: StockView | null;
  act: Act;
  onView: (view: StockView | null) => void;
}) {
  if (!view) return null;
  const close = () => onView(null);
  const commit = (action: StockAction, units = 1) => {
    close();
    act(item, action, units);
  };
  const select = (action: StockView) => selectView(item, action, act, onView);
  function sheet(view: StockView) {
    switch (view) {
      case "move":
        return <MoveSheet householdId={householdId} item={item} onClose={close} />;
      case "check":
        return (
          <ExpiredSheet
            householdId={householdId}
            item={item}
            position={1}
            total={1}
            onLater={close}
            onDone={close}
          />
        );
      default:
        return (
          <StockActionSheet
            item={item}
            view={view}
            onSelect={select}
            commit={commit}
            onClose={close}
          />
        );
    }
  }
  return createPortal(sheet(view), document.body);
}

function StockActionSheet({
  item,
  view,
  onClose,
  onSelect,
  commit,
}: {
  item: StockItem;
  view: "menu" | TakeOut;
  onClose: () => void;
  onSelect: (view: StockView) => void;
  commit: (action: StockAction, units?: number) => void;
}) {
  const { t } = useTranslation();
  const title =
    view !== "menu" && tracksWholePacks(item) ? t(`takeOut.packs.${view}`) : t(`takeOut.${view}`);
  const heading = useRef<HTMLHeadingElement>(null);
  // A count replaces the focused menu button while the same dialog stays open.
  useEffect(() => {
    if (view !== "menu") heading.current?.focus();
  }, [view]);
  return (
    <Sheet label={title} onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto [&_button:focus-visible]:-outline-offset-4">
        <div className="flex items-center justify-between gap-2">
          <h2
            ref={heading}
            tabIndex={-1}
            className={`sheet-title outline-none ${view === "discarded" ? "text-danger-ink" : ""}`}
          >
            {title}
          </h2>
          <button
            type="button"
            className="pressable flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 pointer-hover:bg-chip"
            aria-label={t("detail.close")}
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="flex items-center gap-2.5">
          <StockIdentity item={item} />
          {item.counted && <span className="text-sm font-bold">{countLabel(t, item)}</span>}
        </div>
        {view === "menu" ? (
          <MoreActions item={item} onOpen={() => commit("open")} onSelect={onSelect} />
        ) : (
          <TakeOutQuantity
            key={item.units}
            item={item}
            action={view}
            take={(count) => commit(view, count)}
          />
        )}
      </div>
    </Sheet>
  );
}

/** Everything one lot can do, in the same order wherever its "…" is. */
function MoreActions({
  item,
  onOpen,
  onSelect,
}: {
  item: StockItem;
  onOpen: () => void;
  onSelect: (view: StockView) => void;
}) {
  const { t } = useTranslation();
  const expired = isExpired(item, useToday());
  const row =
    "pressable flex min-h-14 items-center gap-2.5 px-4 text-left font-extrabold text-brand-ink pointer-hover:bg-chip";
  const asks = <Icon name="chevronRight" className="ml-auto text-ink-2" size={17} />;
  return (
    <div className="flex flex-col divide-y divide-divider overflow-hidden rounded-2xl border border-line bg-card">
      <button type="button" onClick={() => onSelect(expired ? "check" : "eaten")} className={row}>
        <Icon name={expired ? "fridgeCheck" : consumeIcon(item)} size={20} />
        {expired ? t("badge.check") : consumeLabel(t, item)}
        {(expired || item.units > 1) && asks}
      </button>
      {canOpen(item) && (
        <button type="button" onClick={onOpen} className={row}>
          <Icon name="opened" size={20} />
          {t("actions.markOpen")}
        </button>
      )}
      <button type="button" onClick={() => onSelect("move")} className={row}>
        <Icon name="box" size={20} />
        {t("actions.move")}
        {asks}
      </button>
      <button
        type="button"
        onClick={() => onSelect("discarded")}
        className="pressable flex min-h-14 items-center gap-2.5 px-4 text-left font-extrabold text-danger-ink pointer-hover:bg-danger/5"
      >
        <Icon name="bin" size={20} />
        {t("actions.discard")}
        {item.units > 1 && <Icon name="chevronRight" className="ml-auto" size={17} />}
      </button>
    </div>
  );
}

function TakeOutQuantity({
  item,
  action,
  take,
}: {
  item: StockItem;
  action: TakeOut;
  take: (units: number) => void;
}) {
  const { t } = useTranslation();
  const [units, setUnits] = useState(1);
  const discard = action === "discarded";
  if (item.units <= 3) {
    return (
      <div className="flex gap-2">
        {Array.from({ length: item.units }, (_, i) => {
          const count = i + 1;
          const remaining = item.units - count;
          const label = remaining === 0 ? t("takeOut.all", { count }) : count;
          const hint = t("takeOut.remaining", { count: remaining });
          return (
            <button
              type="button"
              key={count}
              aria-label={`${label} · ${hint}`}
              onClick={() => take(count)}
              className={`pressable flex min-h-[76px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl border bg-card px-1 text-xl font-extrabold tabular-nums ${discard ? "border-danger-ink/35 text-danger-ink pointer-hover:bg-danger/5" : "border-line text-brand-ink pointer-hover:bg-chip"}`}
            >
              {label}
              <span className="text-xs font-semibold text-ink-2">{hint}</span>
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <>
      <div className="flex items-center justify-between gap-2 rounded-2xl bg-card px-3.5 py-2.5">
        <span className="text-sm font-bold">{t("detail.inStock", { count: item.units })}</span>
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
        className={`pressable ${discard ? "action-danger" : "action-primary"}`}
      >
        <Icon name={discard ? "bin" : consumeIcon(item)} size={22} />
        {discard ? t("actions.discard") : consumeLabel(t, item)}
      </button>
      <div className="flex gap-1.5">
        {[...(item.counted ? packRemovalOptions(item) : []), item.units].map((count) => (
          <button
            type="button"
            key={count}
            onClick={() => take(count)}
            aria-label={count === item.units ? undefined : t("takeOut.packLabel", { count })}
            className={`pressable min-h-11 flex-1 rounded-full border border-line bg-card px-3 text-sm font-extrabold tabular-nums ${discard ? "text-danger-ink" : "text-brand-ink"}`}
          >
            {t(count === item.units ? "takeOut.all" : "takeOut.pack", { count })}
          </button>
        ))}
      </div>
    </>
  );
}
