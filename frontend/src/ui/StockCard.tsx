import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type PointerEvent, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { openCommand, takeOutCommand } from "../data/commands";
import type { Command } from "../data/speis";
import { haptic } from "./haptics";
import { Icon } from "./Icon";
import { HOLDABLE, SLOP, useLongPress } from "./longPress";
import { nameIn } from "./messageName";
import { agoLabel, displayVariant, isDrink, isExpired, relativeDay, type StockItem } from "./model";
import { tracksWholePacks, wholePackLabel } from "./packQuantities";
import {
  HomeExpiry,
  LevelLabel,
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

/** How much a lot holds in words: "6 pieces", "2 × 6" for whole packs or "×3", and null for a single one. */
export function lotAmount(t: TFunction, item: StockItem): string | null {
  if (tracksWholePacks(item)) return wholePackLabel(item);
  return countLabel(t, item) ?? (showsTimes(item) ? `×${item.units}` : null);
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
  const undoable = useUndoable(householdId);

  return (item: StockItem, action: StockAction, units = 1) => {
    const command = commandFor(action, item, today, units);
    if (!command) return;
    const named = nameIn(lotName(item, item.variant));
    const label = units > 1 ? `${named} ×${units}` : named;
    const doneKey = action === "eaten" && isDrink(item) ? "drunk" : action;
    const done = t(`actions.done.${doneKey}`, { name: label });
    haptic("confirm");
    undoable(command, done);
  };
}

/** Where a lot is and how much is left, after its date. A full lot says nothing about its amount. */
function StockMeta({ item }: { item: StockItem }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const kind = useLotKind()(item, item.variant);
  const part = "mr-2 inline-flex items-center gap-[3px] align-middle last:mr-0";
  return (
    <>
      {kind && <span className={`${part} font-bold`}>{kind}</span>}
      <span className="mr-2 align-middle font-bold [overflow-wrap:anywhere] last:mr-0">
        {item.location.name}
      </span>
      {item.counted ? (
        <span className={`${part} font-extrabold text-ink`}>{countLabel(t, item)}</span>
      ) : (
        item.level !== "full" && (
          <span className={part}>
            <LevelLabel level={item.level} />
          </span>
        )
      )}
      {item.frozenOn ? (
        <span className={part}>
          <Icon name="snow" size={12} />
          {t("stock.frozenWhen", { when: agoLabel(item.frozenOn, today, t, language) })}
        </span>
      ) : (
        item.openedOn && (
          <span className={part}>
            <Icon name="opened" size={12} />
            {t("stock.openedWhen", { when: relativeDay(item.openedOn, today, t, language) })}
          </span>
        )
      )}
    </>
  );
}

/** Use the same food, variety and count in the list and the action sheet. */
function StockIdentity({ item, home = false }: { item: StockItem; home?: boolean }) {
  const language = useLanguage();
  const name = useLotName();
  const wholePacks = tracksWholePacks(item);
  const variety =
    item.variant && !item.needsVariant ? displayVariant(item, item.variant, language) : null;
  return (
    <>
      <span className={home ? "absolute left-3 top-1/2 -translate-y-1/2" : "contents"}>
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          homemade={item.homemade}
          count={showsTimes(item) && !wholePacks ? item.units : undefined}
          spokenCount={false}
        />
      </span>
      <span className={home ? "block min-w-0" : "min-w-0 flex-1"}>
        <span className="flex items-baseline gap-1 font-extrabold">
          <span className="min-w-0 break-words hyphens-auto text-base leading-snug">
            {name(item, variety ? null : item.variant)}
          </span>
          {showsTimes(item) && !wholePacks && <span className="sr-only">, ×{item.units}</span>}
          {wholePacks && (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-sm text-brand-ink">
              <Icon name="pack" size={13} />
              {wholePackLabel(item)}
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
      ) {
        haptic();
        onSwipe();
      }
    },
    onPointerCancel() {
      start.current = null;
    },
  };
}

export function StockCard({
  item,
  householdId,
  className = "",
  onSelect,
}: {
  item: StockItem;
  householdId: string;
  className?: string;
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
      data-motion
      className={`food-row @container relative flex min-w-0 touch-pan-y items-center gap-1 rounded-none border-0 border-divider border-t py-2 pr-1 pl-17 max-[360px]:pl-16 max-[20rem]:flex-wrap max-[20rem]:justify-end ${HOLDABLE} ${className}`}
    >
      {/* The link is inline, so the place and the amount run on in the line of its date. */}
      <div className="min-w-0 flex-1 text-xs font-semibold leading-relaxed text-ink-2 max-[20rem]:basis-full">
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: item.foodId }}
          aria-describedby={metaId}
          draggable={false}
          {...hold}
          className="text-ink no-underline outline-none after:absolute after:inset-0 focus-visible:after:outline-3 focus-visible:after:-outline-offset-3 focus-visible:after:outline-focus"
        >
          <StockIdentity item={item} home />
          <HomeExpiry item={item} />
        </Link>
        <span id={metaId}>
          <StockMeta item={item} />
        </span>
      </div>
      <button
        type="button"
        onClick={() => onSelect(expired ? "check" : "eaten")}
        aria-haspopup={expired || item.units > 1 ? "dialog" : undefined}
        aria-label={`${primary} · ${name}`}
        aria-describedby={metaId}
        title={primary}
        className="pressable relative action-secondary action-inline min-w-11 shrink-0 px-2"
      >
        {expired ? primary : <Icon name={isDrink(item) ? "drink" : "utensils"} size={22} />}
      </button>
      <button
        type="button"
        ref={more}
        aria-haspopup="dialog"
        aria-label={t("actions.more", { name })}
        aria-describedby={metaId}
        onClick={() => onSelect("menu")}
        className="pressable relative flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 active:bg-chip pointer-hover:bg-chip"
      >
        <Icon name="more" size={20} strokeWidth={3} />
      </button>
    </div>
  );
}
