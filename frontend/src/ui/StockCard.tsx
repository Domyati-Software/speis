import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openCommand, takeOutCommand } from "../data/commands";
import { countedUnits, shortfall } from "../data/optimistic";
import { useFoods, useShopping, useStock } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon, type IconName } from "./Icon";
import { HOLDABLE, SLOP, useLongPress } from "./longPress";
import {
  displayVariant,
  isLiquid,
  isOnShoppingList,
  lotName,
  relativeDay,
  type StockItem,
} from "./model";
import { consumeIcon, tracksWholePacks } from "./packQuantities";
import {
  Avatar,
  ExpiryStack,
  LevelBars,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
  useToday,
} from "./parts";
import { useUndoable } from "./toast";

export type StockAction = "eaten" | "discarded" | "open";

const ACTIONS: { action: StockAction; icon: IconName; className: string }[] = [
  { action: "eaten", icon: "utensils", className: "bg-act-eaten" },
  { action: "discarded", icon: "bin", className: "bg-act-thrown" },
  { action: "open", icon: "opened", className: "bg-act-opened" },
];

// Keep a 44px close button visible when the actions slide out.
const CLOSE_WIDTH = 44;
const SWIPE_HINT_KEY = "speis.swipeHintSeen";

function hasSeenSwipeHint(): boolean {
  try {
    return sessionStorage.getItem(SWIPE_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function markSwipeHintSeen() {
  try {
    sessionStorage.setItem(SWIPE_HINT_KEY, "1");
  } catch {
    // Storage unavailable; hint simply stays unpersisted.
  }
}

function useSwipePeek(peek: boolean, interrupted: boolean) {
  const [peeking, setPeeking] = useState(false);

  useEffect(() => {
    if (interrupted) {
      setPeeking(false);
      return;
    }
    if (
      !peek ||
      hasSeenSwipeHint() ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const start = window.setTimeout(() => {
      markSwipeHintSeen();
      setPeeking(true);
    }, 300);
    const settle = window.setTimeout(() => setPeeking(false), 700);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(settle);
    };
  }, [peek, interrupted]);

  return { peeking, cancel: () => setPeeking(false) };
}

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
    const doneKey = action === "eaten" && isLiquid(item) ? "drunk" : action;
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

export function StockMeta({ item }: { item: StockItem }) {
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
        item.addedBy && <Avatar member={item.addedBy} />
      )}
    </span>
  );
}

export function SwipeCard({
  item,
  householdId,
  open,
  onOpenChange,
  onAction,
  onMove,
  peek = false,
}: {
  item: StockItem;
  householdId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: StockAction) => void;
  /** Opens the move sheet on a long press or right click. `null`: nowhere to move to. */
  onMove: (() => void) | null;
  /** Plays a one-time subtle nudge on mount to hint that the card can be swiped left. */
  peek?: boolean;
}) {
  const { t } = useTranslation();
  const food = useName()(item.names);
  const language = useLanguage();
  const name = lotName(food, item, item.variant, language);
  // For foods such as spices the variety already is the name.
  const variety =
    item.needsVariant || !item.variant ? null : displayVariant(item, item.variant, language);
  const today = useToday();
  const quick =
    item.units === 1 &&
    !tracksWholePacks(item) &&
    item.expiresOn !== null &&
    item.expiresOn >= today;
  const consume = t(isLiquid(item) ? "actions.drunk" : "actions.eaten");
  const hold = useLongPress(onMove);
  const [dragX, setDragX] = useState<number | null>(null);
  const swipePeek = useSwipePeek(peek, open || dragX !== null);
  const gesture = useRef<{
    x: number;
    y: number;
    base: number;
    limit: number;
    dragging: boolean;
  } | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) markSwipeHintSeen();
  }, [open]);

  const x =
    dragX !== null
      ? `${dragX}px`
      : open
        ? `calc(${CLOSE_WIDTH}px - 100%)`
        : swipePeek.peeking
          ? "-56px"
          : "0px";
  const transitionClass =
    dragX !== null
      ? ""
      : swipePeek.peeking
        ? "transition-transform duration-[260ms] ease-[cubic-bezier(0.23,1,0.32,1)]"
        : "transition-transform duration-[200ms] ease-[cubic-bezier(0.32,0.72,0,1)]";
  const handleEscape = (event: React.KeyboardEvent) => {
    if (open && event.key === "Escape") {
      onOpenChange(false);
      toggle.current?.focus();
    }
  };

  const down = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.dragging) return;
    swipePeek.cancel();
    if (!(event.target instanceof Element && event.target.closest("button")))
      hold.onPointerDown(event);
    if (event.button !== 0) return;
    const limit = CLOSE_WIDTH - event.currentTarget.clientWidth;
    gesture.current = {
      x: event.clientX,
      y: event.clientY,
      limit,
      base: open ? limit : 0,
      dragging: false,
    };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    hold.onPointerMove(event);
    // A press released off the card (say over the sheet its long press opened) never sends the
    // card a pointerup; a pointer with no button held is not dragging.
    if (event.buttons === 0) gesture.current = null;
    const g = gesture.current;
    if (!g) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      if (Math.abs(dx) < SLOP) return;
      g.dragging = true;
      // Capture on the sliding panel so releasing a swipe cannot click the link or toggle.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setDragX(Math.min(0, Math.max(g.limit, g.base + dx)));
  };
  const up = (event: PointerEvent) => {
    hold.onPointerUp();
    const g = gesture.current;
    gesture.current = null;
    if (!g?.dragging || dragX === null) return;
    if (event.type === "pointerup") onOpenChange(dragX < (g.base === 0 ? -72 : g.base + 72));
    setDragX(null);
  };

  return (
    <div className="food-row relative overflow-hidden max-md:rounded-none max-md:border-0 max-md:border-divider max-md:not-first:border-t">
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={hold.onPointerLeave}
        className={`relative z-10 flex h-full min-h-[72px] touch-pan-y ${HOLDABLE} items-center bg-card ${transitionClass}`}
        style={{ transform: `translateX(${x})` }}
      >
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: item.foodId }}
          draggable={false}
          tabIndex={open ? -1 : undefined}
          onContextMenu={hold.onContextMenu}
          onClickCapture={hold.onClickCapture}
          onClick={(event) => {
            if (!open) return;
            event.preventDefault();
            onOpenChange(false);
          }}
          className={`flex min-w-0 flex-1 items-center gap-x-2 rounded-2xl py-2.5 pl-3 text-ink no-underline focus-visible:-outline-offset-3 sm:gap-x-3 ${variety && !quick ? "flex-wrap gap-y-1.5" : ""}`}
        >
          <Tile
            short={item.short}
            icon={item.icon}
            variant={item.variant}
            tile={item.tile}
            homemade={item.homemade}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-1 font-extrabold">
              <span className="line-clamp-2 min-w-0 break-words hyphens-auto text-base leading-snug">
                {variety ? food : name}
              </span>
              {showsTimes(item) && (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-sm text-brand-ink">
                  {tracksWholePacks(item) && <Icon name="pack" size={13} />}×{item.units}
                </span>
              )}
            </span>
            {variety && (
              <span className="block break-words text-sm font-semibold [overflow-wrap:anywhere]">
                {variety}
              </span>
            )}
            {(!variety || quick) && (
              <span className="mt-1 block">
                <StockMeta item={item} />
              </span>
            )}
            {quick && <ExpiryStack item={item} layout="row" />}
          </span>
          {!quick &&
            (variety ? (
              <span className="flex basis-full items-center justify-between gap-2">
                <span className="min-w-0 max-w-[55%]">
                  <StockMeta item={item} />
                </span>
                <ExpiryStack item={item} layout="inline" />
              </span>
            ) : (
              <ExpiryStack item={item} layout="card" />
            ))}
        </Link>
        {quick && (
          <button
            type="button"
            inert={open}
            aria-hidden={open}
            aria-label={`${consume} · ${name}`}
            onClick={() => onAction("eaten")}
            className="pressable ml-1 min-h-11 shrink-0 rounded-full bg-brand-soft px-3 text-[13px] font-extrabold text-brand-ink"
          >
            {consume}
          </button>
        )}
        <button
          type="button"
          aria-label={t("actions.more", { name })}
          aria-expanded={open}
          ref={toggle}
          style={{ width: CLOSE_WIDTH }}
          onKeyDown={handleEscape}
          onClick={() => onOpenChange(!open)}
          className="pressable flex aspect-square shrink-0 items-center justify-center rounded-xl text-ink-2 active:bg-chip pointer-hover:bg-chip focus-visible:-outline-offset-4"
        >
          <Icon name={open ? "close" : "more"} size={20} strokeWidth={open ? 2 : 3} />
        </button>
      </div>
      <div
        className="absolute inset-y-0 right-0 grid grid-flow-col auto-cols-fr bg-card"
        style={{ left: CLOSE_WIDTH }}
        aria-hidden={!open}
        inert={!open}
      >
        {ACTIONS.map(({ action, icon, className }) => {
          const disabled = action === "open" && !canOpen(item);
          return (
            <button
              key={action}
              type="button"
              disabled={disabled}
              onClick={() => onAction(action)}
              onKeyDown={handleEscape}
              className={`flex min-w-0 select-none touch-manipulation flex-col items-center justify-center gap-1 px-1 text-center text-xs font-bold leading-tight text-white transition-[filter,opacity] duration-150 ease-out enabled:active:brightness-90 [&>*]:transition-transform [&>*]:duration-150 [&>*]:ease-[cubic-bezier(0.23,1,0.32,1)] enabled:active:[&>*]:scale-95 enabled:pointer-hover:brightness-95 focus-visible:-outline-offset-4 focus-visible:outline-white disabled:opacity-45 ${className}`}
            >
              <Icon name={action === "eaten" ? consumeIcon(item) : icon} size={20} />
              <span className="w-full">
                {t(action === "eaten" && isLiquid(item) ? "actions.drunk" : `actions.${action}`)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
