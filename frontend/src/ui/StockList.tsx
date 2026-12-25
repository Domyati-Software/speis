import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExpiredSheet } from "./ExpiredPrompt";
import { Icon } from "./Icon";
import { MoveSheet } from "./MoveSheet";
import { isExpired, type StockItem } from "./model";
import { consumeIcon, packRemovalOptions, tracksWholePacks } from "./packQuantities";
import { Tile, useLotName, useToday } from "./parts";
import { Sheet } from "./Sheet";
import { Stepper } from "./Stepper";
import {
  canOpen,
  consumeLabel,
  lotAmount,
  type StockAction,
  StockCard,
  type StockView,
  type TakeOut,
  useStockAction,
} from "./StockCard";

type Act = ReturnType<typeof useStockAction>;

/**
 * The sheets that act on the lots of one page: the menu, how many to take out, where to move a lot
 * and what became of it after its date. Every list of stock uses this, so "…" means one thing.
 * `open(lot, view)` shows one, and `sheets` goes anywhere on the page, once. `open` is the same
 * function for the life of the page, so a memoised row is not drawn again for a new one. The open lot is found
 * by its id among `items`, so a sheet follows its live lot and closes when a sync removes it.
 */
export function useLotSheets(householdId: string, items: readonly StockItem[]) {
  const act = useStockAction(householdId);
  const [shown, setShown] = useState<{ id: string; view: StockView } | null>(null);
  const item = shown && items.find((each) => each.id === shown.id);
  const show = (lot: StockItem, view: StockView) => {
    // One piece goes out at once; more than one first asks how many.
    if ((view === "eaten" || view === "discarded") && lot.units === 1) {
      setShown(null);
      act(lot, view, 1);
    } else setShown({ id: lot.id, view });
  };
  const latest = useRef(show);
  useLayoutEffect(() => {
    latest.current = show;
  });
  const open = useCallback((lot: StockItem, view: StockView) => latest.current(lot, view), []);
  const sheets = item && shown && (
    <LotSheets
      householdId={householdId}
      item={item}
      view={shown.view}
      act={act}
      onSelect={(view) => show(item, view)}
      onClose={() => setShown(null)}
    />
  );
  return { open, sheets };
}

/** The cards of Eat soon. `list` draws some of `items`, once for each date group; `sheets` goes
 * on the page once. */
export function useStockList(householdId: string, items: readonly StockItem[]) {
  const lots = useLotSheets(householdId, items);
  const list = (shown: readonly StockItem[]) => (
    <div className="food-grid max-md:gap-0 max-md:overflow-hidden max-md:rounded-2xl max-md:border max-md:border-line">
      {shown.map((item) => (
        <StockCard
          key={item.id}
          householdId={householdId}
          item={item}
          onSelect={(view) => lots.open(item, view)}
        />
      ))}
    </div>
  );
  return { list, sheets: lots.sheets };
}

function LotSheets({
  householdId,
  item,
  view,
  act,
  onSelect: select,
  onClose: close,
}: {
  householdId: string;
  item: StockItem;
  view: StockView;
  act: Act;
  onSelect: (view: StockView) => void;
  onClose: () => void;
}) {
  const commit = (action: StockAction, units = 1) => {
    close();
    act(item, action, units);
  };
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
  return sheet(view);
}

/** The "…" of one lot: what it can do, and how many of it when that needs a number. */
export function StockActionSheet({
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
  const name = useLotName()(item, item.variant);
  const lot = [lotAmount(t, item), item.location.name].filter(Boolean).join(" · ");
  const wholePacks = tracksWholePacks(item);
  const head =
    view === "menu"
      ? { title: name, label: t("actions.more", { name }), subtitle: lot }
      : {
          title: t(wholePacks ? `takeOut.packs.${view}` : `takeOut.${view}`),
          subtitle: `${name} · ${lot}`,
        };
  return (
    <Sheet
      {...head}
      lead={
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          homemade={item.homemade}
        />
      }
      tone={view === "discarded" ? "danger" : undefined}
      onClose={onClose}
    >
      <div className="flex flex-col gap-3 overflow-y-auto [&_button:focus-visible]:-outline-offset-4">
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
  const row = "pressable menu-row";
  const asks = <Icon name="chevronRight" className="ml-auto text-ink-2" size={17} />;
  return (
    <div className="menu-list">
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
        className={row}
        data-tone="danger"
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
