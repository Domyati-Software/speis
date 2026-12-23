import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type PointerEvent, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { openCommand, takeOutCommand } from "../data/commands";
import { countedUnits, shortfall } from "../data/optimistic";
import { useFoods, useShopping, useStock } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon } from "./Icon";
import { HOLDABLE, SLOP, useLongPress } from "./longPress";
import {
  displayVariant,
  isDrink,
  isExpired,
  isOnShoppingList,
  relativeDay,
  type StockItem,
} from "./model";
import { consumeIcon, tracksWholePacks, wholePackLabel } from "./packQuantities";
import {
  Avatar,
  ExpiryStack,
  LevelBars,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useToday,
} from "./parts";
import { useUndoable } from "./toast";

export type TakeOut = "eaten" | "discarded";
export type StockAction = TakeOut | "open";
export type StockView = "menu" | "move" | "check" | TakeOut;

export function commandFor(
  action: StockAction,
  item: StockItem,
  today: string,
  units = 1,
): Command | null {
  switch (action) {
    case "eaten":
    case "discarded":
      return takeOutCommand(item, action, units);
    case "open":
      return canOpen(item) ? openCommand(item, today) : null;
  }
}

/** An opened unit can be tracked independently of the remaining pieces or packs. */
export function canOpen(item: StockItem): boolean {
  return item.openedOn === null && (!item.counted || !item.homemade);
}

export function consumeLabel(t: TFunction, item: StockItem): string {
  return t(isDrink(item) ? "actions.drink" : "actions.eat");
}

/** "6 pieces" or "3 portions" for a counted lot, null for one with a level. */
export function countLabel(
  t: TFunction,
  item: Pick<StockItem, "counted" | "units" | "homemade">,
): string | null {
  if (!item.counted) return null;
  return item.homemade
    ? t("flows.homemade.portionCount", { count: item.units })
    : t("stock.pieceCount", { count: item.units });
}

/** The " ×3" after a name: a counted lot says its count elsewhere. */
export function showsTimes(item: StockItem): boolean {
  return item.units > 1 && !item.counted;
}

/** A name for part of a lot, such as "Milch ×2", or the plain name for all of it. */
export function partName(name: string, item: StockItem, units: number | undefined): string {
  return units !== undefined && units < item.units ? `${name} ×${units}` : name;
}

/**
 * Runs a stock action with an undo toast. Taking a food below its minimum also says that it went
 * on the shopping list, which is the server's rule, so nobody has to add it by hand.
 */
export function useStockAction(householdId: string) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const today = useToday();
  const stock = useStock(householdId).data;
  const foods = useFoods(householdId).data;
  const shopping = useShopping(householdId).data;
  const undoable = useUndoable(householdId);

  return (item: StockItem, action: StockAction, units = 1) => {
    const command = commandFor(action, item, today, units);
    if (!command) return;
    const named = lotName(item, item.variant);
    const label = units > 1 ? `${named} ×${units}` : named;
    const doneKey = action === "eaten" && isDrink(item) ? "drunk" : action;
    const done = t(`actions.done.${doneKey}`, { name: label });
    const food = foods?.find((f) => f.id === item.foodId);
    // The opened unit goes first, so what stays of this lot is sealed.
    const left = (stock ?? [])
      .filter((other) => other.foodId === item.foodId)
      .reduce((sum, other) => sum + countedUnits(other.units, other.level), 0);
    const leftAfter = left - countedUnits(item.units, item.level) + Math.max(0, item.units - units);
    const listed = isOnShoppingList(shopping, item.foodId);
    const restocks =
      (action === "eaten" || action === "discarded") &&
      shortfall(food?.minQuantity ?? 1, food?.packSize ?? 1, leftAfter) > 0;
    undoable(command, restocks && !listed ? t("actions.onList", { done }) : done);
  };
}

function StockMeta({ item }: { item: StockItem }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const kind = useLotKind()(item, item.variant);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-ink-2">
      {kind && <span className="font-bold">{kind}</span>}
      <span className="max-w-full break-words font-bold text-ink-2">{item.location.name}</span>
      {item.counted ? (
        <span className="font-extrabold text-ink">{countLabel(t, item)}</span>
      ) : (
        <LevelBars level={item.level} />
      )}
      {item.openedOn ? (
        <span className="inline-flex min-w-0 items-center gap-[3px]">
          <Icon name="opened" size={12} />
          {t("stock.openedWhen", { when: relativeDay(item.openedOn, today, t, language) })}
        </span>
      ) : (
        item.addedBy && (
          <span className="@max-[320px]:hidden">
            <Avatar member={item.addedBy} />
          </span>
        )
      )}
    </span>
  );
}

/** Use the same food, variety and count in the list and the action sheet. */
export function StockIdentity({ item }: { item: StockItem }) {
  const language = useLanguage();
  const name = useLotName();
  const wholePacks = tracksWholePacks(item);
  const variety =
    item.variant && !item.needsVariant ? displayVariant(item, item.variant, language) : null;
  return (
    <>
      <Tile
        short={item.short}
        icon={item.icon}
        variant={item.variant}
        tile={item.tile}
        homemade={item.homemade}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1 font-extrabold">
          <span className="min-w-0 break-words hyphens-auto text-base leading-snug">
            {name(item, variety ? null : item.variant)}
          </span>
          {(wholePacks || showsTimes(item)) && (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-sm text-brand-ink">
              {wholePacks && <Icon name="pack" size={13} />}
              {wholePacks ? wholePackLabel(item) : `×${item.units}`}
            </span>
          )}
        </span>
        {variety && (
          <span className="block text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">
            {variety}
          </span>
        )}
      </span>
    </>
  );
}

// Capture horizontal drags on the row so release can't click the food link or either button.
function useSwipeLeft(onSwipe: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onPointerDown(event: PointerEvent) {
      start.current =
        event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    },
    onPointerMove(event: PointerEvent) {
      const from = start.current;
      if (!from || !event.isPrimary || !event.buttons) return;
      const dx = Math.abs(event.clientX - from.x);
      const dy = Math.abs(event.clientY - from.y);
      if (dy > SLOP && dy > dx) start.current = null;
      else if (dx > SLOP) event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerUp(event: PointerEvent) {
      const from = start.current;
      start.current = null;
      if (
        from &&
        from.x - event.clientX >= 72 &&
        event.currentTarget.hasPointerCapture(event.pointerId)
      )
        onSwipe();
    },
    onPointerCancel() {
      start.current = null;
    },
  };
}

export function StockCard({
  item,
  householdId,
  onSelect,
}: {
  item: StockItem;
  householdId: string;
  onSelect: (action: StockView) => void;
}) {
  const { t } = useTranslation();
  const name = useLotName()(item, item.variant);
  const expired = isExpired(item, useToday());
  const primary = expired ? t("badge.check") : consumeLabel(t, item);
  const metaId = useId();
  const hold = useLongPress(() => onSelect("move"));
  const more = useRef<HTMLButtonElement>(null);
  const swipe = useSwipeLeft(() => {
    more.current?.focus({ preventScroll: true });
    onSelect("menu");
  });
  return (
    <div
      {...swipe}
      className={`food-row @container flex min-w-0 touch-pan-y flex-col justify-between max-md:rounded-none max-md:border-0 max-md:border-divider max-md:not-first:border-t ${HOLDABLE}`}
    >
      <Link
        to="/h/$householdId/food/$foodId"
        params={{ householdId, foodId: item.foodId }}
        aria-describedby={metaId}
        draggable={false}
        {...hold}
        className="flex flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-2xl px-3 pt-3.5 pb-1 text-ink no-underline focus-visible:-outline-offset-3"
      >
        <StockIdentity item={item} />
        <ExpiryStack item={item} layout="row" />
      </Link>
      <div className="flex items-center gap-1 pr-1 pb-1 pl-3">
        <div id={metaId} className="min-w-0 flex-1">
          <StockMeta item={item} />
        </div>
        <button
          type="button"
          onClick={() => onSelect(expired ? "check" : "eaten")}
          aria-haspopup={expired || item.units > 1 ? "dialog" : undefined}
          aria-label={`${primary} · ${name}`}
          aria-describedby={metaId}
          className="pressable inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-1 text-[13px] font-bold text-brand-ink active:bg-chip pointer-hover:bg-chip @min-[340px]:px-2 @min-[340px]:text-sm"
        >
          <Icon name={expired ? "eye" : consumeIcon(item)} size={17} />
          {primary}
        </button>
        <button
          type="button"
          ref={more}
          aria-haspopup="dialog"
          aria-label={t("actions.more", { name })}
          aria-describedby={metaId}
          onClick={() => onSelect("menu")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 active:bg-chip pointer-hover:bg-chip"
        >
          <Icon name="more" size={20} strokeWidth={3} />
        </button>
      </div>
    </div>
  );
}
