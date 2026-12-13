import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type PointerEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { goneCommand, moveCommand, openCommand, takeOutCommand } from "../data/commands";
import { countedUnits, shortfall } from "../data/optimistic";
import { useFoods, useHousehold, useShopping, useStock } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon, type IconName } from "./Icon";
import { HOLDABLE, SLOP, useLongPress } from "./longPress";
import { isOnShoppingList, type Location, relativeDay, type StockItem } from "./model";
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

export type StockAction = "eaten" | "discarded" | "gone" | "freeze" | "open";

/** `move` sends no command: it asks where to. */
const ACTIONS: { action: StockAction | "move"; icon: IconName; className: string }[] = [
  { action: "eaten", icon: "check", className: "bg-act-eaten" },
  { action: "discarded", icon: "bin", className: "bg-act-thrown" },
  { action: "freeze", icon: "snow", className: "bg-act-freeze" },
  { action: "move", icon: "box", className: "bg-act-move" },
  { action: "open", icon: "opened", className: "bg-act-opened" },
];

const ACTION_WIDTH = 56;
const OPEN_X = -ACTION_WIDTH * ACTIONS.length;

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
    case "gone":
      return goneCommand({ ...item, units });
    case "freeze":
      if (!freezer || item.location.kind === "freezer") return null;
      return moveCommand(item, freezer, today);
    case "open":
      return canOpen(item) ? openCommand(item, today) : null;
  }
}

/** A single container can be opened. Pieces in a pack and portions are taken out instead. */
export function canOpen(item: StockItem): boolean {
  return item.openedOn === null && (!item.counted || item.packSize === 1);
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
      (action === "eaten" || action === "discarded" || action === "gone") &&
      shortfall(food?.minQuantity ?? 1, food?.packSize ?? 1, leftAfter) > 0;
    undoable(command, restocks && !listed ? t("actions.onList", { done }) : done);
    return command.id;
  };
}

export function StockButton({
  icon,
  label,
  onClick,
  selected,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      className="pressable flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-full border border-line bg-card py-2 text-xs font-semibold leading-tight tracking-tight text-brand-ink aria-pressed:border-brand aria-pressed:bg-brand aria-pressed:text-white disabled:bg-track disabled:text-ink-2 min-[390px]:min-h-14 min-[390px]:flex-col min-[390px]:max-[419px]:text-[11px]"
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  );
}

export function StockMeta({ item }: { item: StockItem }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const kind = useLotKind()(item, item.variant);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-ink-2">
      {kind && <span className="font-bold">{kind}</span>}
      <span className="whitespace-nowrap rounded-full bg-chip px-2 py-0.5 font-bold text-chip-ink">
        {item.location.name}
      </span>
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
  const name = useLotName()(item, item.variant);
  const hold = useLongPress(onMove);
  const [dragX, setDragX] = useState<number | null>(null);
  const gesture = useRef<{ x: number; y: number; base: number; dragging: boolean } | null>(null);
  const dragged = useRef(false);
  const x = dragX ?? (open ? OPEN_X : 0);

  const down = (event: PointerEvent) => {
    hold.onPointerDown(event);
    if (event.button !== 0) return;
    dragged.current = false;
    gesture.current = {
      x: event.clientX,
      y: event.clientY,
      base: open ? OPEN_X : 0,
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
      dragged.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setDragX(Math.min(0, Math.max(OPEN_X - 24, g.base + dx)));
  };
  const up = () => {
    hold.onPointerUp();
    const g = gesture.current;
    gesture.current = null;
    if (!g?.dragging || dragX === null) return;
    onOpenChange(dragX < (g.base === 0 ? -72 : OPEN_X + 72));
    setDragX(null);
  };

  return (
    <div className="relative overflow-hidden rounded-2xl bg-track">
      <div className="absolute inset-y-0 right-0 flex" aria-hidden={!open} inert={!open}>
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
              style={{ width: ACTION_WIDTH }}
              className={`flex flex-col items-center justify-center gap-1 px-0.5 text-center text-[11px] font-bold leading-[1.1] text-white break-words hyphens-auto transition-opacity duration-150 disabled:opacity-45 ${className}`}
            >
              <Icon name={icon} size={20} />
              {t(`actions.${action}`)}
            </button>
          );
        })}
      </div>
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={hold.onPointerLeave}
        className={`relative flex min-h-[64px] touch-pan-y ${HOLDABLE} items-center rounded-2xl bg-card ${dragX === null ? "transition-transform duration-[180ms] ease-out" : ""} ${x < 0 ? "shadow-[4px_0_12px_rgba(30,38,33,.12)]" : ""}`}
        style={{ transform: `translateX(${x}px)` }}
      >
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: item.foodId }}
          draggable={false}
          onContextMenu={hold.onContextMenu}
          onClickCapture={hold.onClickCapture}
          onClick={(event) => {
            if (dragged.current || open) {
              event.preventDefault();
              if (open && !dragged.current) onOpenChange(false);
            }
          }}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl py-2.5 pl-3 text-ink no-underline"
        >
          <Tile
            short={item.short}
            icon={item.icon}
            tile={item.tile}
            homemade={item.homemade}
            count={showsTimes(item) ? item.units : undefined}
          />
          <span className="min-w-0 flex-1">
            <span className="block line-clamp-2 break-words hyphens-auto text-base font-bold leading-snug">
              {name}
            </span>
            <StockMeta item={item} />
          </span>
          <ExpiryStack item={item} />
        </Link>
        <button
          type="button"
          aria-label={t("actions.more", { name })}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-ink-2"
        >
          <Icon name="more" size={20} strokeWidth={3} />
        </button>
      </div>
    </div>
  );
}
