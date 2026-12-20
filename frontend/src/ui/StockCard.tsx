import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type PointerEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { moveCommand, openCommand, takeOutCommand } from "../data/commands";
import { countedUnits, shortfall } from "../data/optimistic";
import { useFoods, useHousehold, useShopping, useStock } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon, type IconName } from "./Icon";
import { HOLDABLE, SLOP, useLongPress } from "./longPress";
import {
  displayVariant,
  isOnShoppingList,
  type Location,
  lotName,
  relativeDay,
  type StockItem,
} from "./model";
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

export type StockAction = "eaten" | "discarded" | "freeze" | "open";

/** `move` sends no command: it asks where to. */
const ACTIONS: { action: StockAction | "move"; icon: IconName; className: string }[] = [
  { action: "eaten", icon: "utensils", className: "bg-act-eaten" },
  { action: "discarded", icon: "bin", className: "bg-act-thrown" },
  { action: "freeze", icon: "snow", className: "bg-act-freeze" },
  { action: "move", icon: "box", className: "bg-act-move" },
  { action: "open", icon: "opened", className: "bg-act-opened" },
];

// Keep a 44px close button visible when the actions slide out.
const CLOSE_WIDTH = 44;

export function commandFor(
  action: StockAction,
  item: StockItem,
  freezer: Location | undefined,
  today: string,
  units = 1,
): Command | null {
  switch (action) {
    case "eaten":
    case "discarded":
      return takeOutCommand(item, action, units);
    case "freeze":
      if (!freezer || item.location.kind === "freezer") return null;
      return moveCommand(item, freezer, today);
    case "open":
      return canOpen(item) ? openCommand(item, today) : null;
  }
}

/** A lot counted by the piece has no opened unit: you take pieces out instead. */
export function canOpen(item: StockItem): boolean {
  return item.openedOn === null && !item.counted;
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
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId).data;
  const foods = useFoods(householdId).data;
  const shopping = useShopping(householdId).data;
  const undoable = useUndoable(householdId);
  const freezer = household?.locations.find((l) => l.kind === "freezer");

  return (item: StockItem, action: StockAction, units = 1) => {
    const command = commandFor(action, item, freezer, today, units);
    if (!command) return;
    const named = lotName(item, item.variant);
    const label = units > 1 ? `${named} ×${units}` : named;
    const done = t(`actions.done.${action}`, { name: label });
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
  canFreeze = true,
}: {
  item: StockItem;
  householdId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: StockAction) => void;
  /** Opens the move sheet, from the Move action or a long press. `null`: nowhere to move to. */
  onMove: (() => void) | null;
  /** False when the household has no freezer location to freeze into. */
  canFreeze?: boolean;
}) {
  const { t } = useTranslation();
  const food = useName()(item.names);
  const language = useLanguage();
  const name = lotName(food, item, item.variant, language);
  // For foods such as spices the variety already is the name.
  const variety =
    item.needsVariant || !item.variant ? null : displayVariant(item, item.variant, language);
  const hold = useLongPress(onMove);
  const [dragX, setDragX] = useState<number | null>(null);
  const gesture = useRef<{
    x: number;
    y: number;
    base: number;
    limit: number;
    dragging: boolean;
  } | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const x = dragX === null && open ? `calc(${CLOSE_WIDTH}px - 100%)` : `${dragX ?? 0}px`;
  const handleEscape = (event: React.KeyboardEvent) => {
    if (open && event.key === "Escape") {
      onOpenChange(false);
      toggle.current?.focus();
    }
  };

  const down = (event: PointerEvent<HTMLElement>) => {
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
    <div className="food-row relative overflow-hidden">
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={hold.onPointerLeave}
        className={`relative z-10 flex h-full min-h-[72px] touch-pan-y ${HOLDABLE} items-center bg-card ${dragX === null ? "transition-transform duration-[180ms] ease-out" : ""}`}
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
          className={`flex min-w-0 flex-1 items-center gap-x-2 rounded-2xl py-2.5 pl-3 text-ink no-underline focus-visible:-outline-offset-3 sm:gap-x-3 ${variety ? "flex-wrap gap-y-1.5" : ""}`}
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
                <span className="shrink-0 text-sm text-brand-ink">×{item.units}</span>
              )}
            </span>
            {variety ? (
              <span className="line-clamp-2 break-words text-sm font-semibold">{variety}</span>
            ) : (
              <span className="mt-1 block">
                <StockMeta item={item} />
              </span>
            )}
          </span>
          {variety ? (
            <span className="flex basis-full items-center justify-between gap-2">
              <span className="min-w-0 max-w-[55%]">
                <StockMeta item={item} />
              </span>
              <ExpiryStack item={item} layout="inline" />
            </span>
          ) : (
            <ExpiryStack item={item} layout="card" />
          )}
        </Link>
        <button
          type="button"
          aria-label={t("actions.more", { name })}
          aria-expanded={open}
          ref={toggle}
          style={{ width: CLOSE_WIDTH }}
          onKeyDown={handleEscape}
          onClick={() => onOpenChange(!open)}
          className="flex aspect-square shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-chip focus-visible:-outline-offset-4"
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
          const disabled =
            (action === "freeze" && (!canFreeze || item.location.kind === "freezer")) ||
            (action === "move" && !onMove) ||
            (action === "open" && !canOpen(item));
          return (
            <button
              key={action}
              type="button"
              disabled={disabled}
              onClick={() => (action === "move" ? onMove?.() : onAction(action))}
              onKeyDown={handleEscape}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 text-center text-[11px] font-bold leading-tight text-white [overflow-wrap:anywhere] hyphens-auto transition-opacity duration-150 enabled:hover:opacity-85 focus-visible:-outline-offset-4 focus-visible:outline-white disabled:opacity-45 sm:text-xs ${className}`}
            >
              <Icon name={icon} size={20} />
              <span className="w-full">{t(`actions.${action}`)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
