import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { ExpiredSheet } from "./ExpiredPrompt";
import { Icon } from "./Icon";
import { MoveSheet } from "./MoveSheet";
import type { StockItem } from "./model";
import { consumeIcon, packRemovalOptions, tracksWholePacks } from "./packQuantities";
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

// Keep the sheet with its live lot. A sync that removes the lot also dismisses the sheet.
function StockEntry({
  item,
  householdId,
  act,
}: {
  item: StockItem;
  householdId: string;
  act: ReturnType<typeof useStockAction>;
}) {
  const [view, setView] = useState<StockView | null>(null);
  const close = () => setView(null);
  const commit = (action: StockAction, units = 1) => {
    close();
    act(item, action, units);
  };
  function select(action: StockView) {
    if ((action === "eaten" || action === "discarded") && item.units === 1) commit(action);
    else setView(action);
  }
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
            onDiscard={() => select("discarded")}
            commit={commit}
            onClose={close}
          />
        );
    }
  }
  return (
    <>
      <StockCard householdId={householdId} item={item} onSelect={select} />
      {view && createPortal(sheet(view), document.body)}
    </>
  );
}

function StockActionSheet({
  item,
  view,
  onClose,
  onDiscard,
  commit,
}: {
  item: StockItem;
  view: "menu" | TakeOut;
  onClose: () => void;
  onDiscard: () => void;
  commit: (action: StockAction, units?: number) => void;
}) {
  const { t } = useTranslation();
  const title =
    view !== "menu" && tracksWholePacks(item) ? t(`takeOut.packs.${view}`) : t(`takeOut.${view}`);
  const heading = useRef<HTMLHeadingElement>(null);
  // Discard replaces the focused menu button while the same dialog stays open.
  useEffect(() => {
    if (view === "discarded") heading.current?.focus();
  }, [view]);
  return (
    <Sheet label={title} onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto [&_button:focus-visible]:-outline-offset-4">
        <div className="flex items-center justify-between gap-2">
          <h2
            ref={heading}
            tabIndex={-1}
            className={`form-title outline-none ${view === "discarded" ? "text-danger-ink" : "text-brand-ink"}`}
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
          <MoreActions item={item} onOpen={() => commit("open")} onDiscard={onDiscard} />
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

function MoreActions({
  item,
  onOpen,
  onDiscard,
}: {
  item: StockItem;
  onOpen: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col divide-y divide-divider overflow-hidden rounded-2xl border border-line bg-card">
      {canOpen(item) && (
        <button
          type="button"
          onClick={onOpen}
          className="pressable flex min-h-14 items-center gap-2.5 px-4 text-left font-extrabold text-brand-ink pointer-hover:bg-chip"
        >
          <Icon name="opened" size={20} />
          {t("actions.markOpen")}
        </button>
      )}
      <button
        type="button"
        onClick={onDiscard}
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
