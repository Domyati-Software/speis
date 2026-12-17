import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { forgetShelfLifeCommand, MAX_FIXED_DAYS, setShelfLifeCommand } from "../data/commands";
import { useCategoryName, useHousehold } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon } from "../ui/Icon";
import {
  estimateReason,
  type FoodChoice,
  type ShelfLife,
  type StockItem,
  shelfLifeLabel,
  shelfLivesOf,
} from "../ui/model";
import { PrimaryButton, Tile, useName } from "../ui/parts";
import { Stepper } from "../ui/Stepper";
import { useUndoable } from "../ui/toast";
import { SheetButton } from "./Remembered";

/** "Milch · Kühlschrank". */
function useShelfLifeName(): (shelfLife: ShelfLife) => string {
  const name = useName();
  return (shelfLife) => `${name(shelfLife.food.names)} · ${shelfLife.location.name}`;
}

/** "Milch · Kühlschrank", then "~ 9 Tage · gelernt aus deinen letzten 3 Einträgen". */
export function ShelfLifeRow({
  householdId,
  shelfLife,
  onOpen,
}: {
  householdId: string;
  shelfLife: ShelfLife;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const label = useShelfLifeName();
  const categoryName = useCategoryName(householdId);
  const { food, prediction } = shelfLife;
  return (
    <li className="border-divider border-t first:border-t-0">
      <button
        type="button"
        onClick={onOpen}
        className="pressable flex min-h-16 w-full items-center gap-3 px-3.5 py-2 text-left"
      >
        <Tile short={food.short} icon={food.icon} tile={food.tile} homemade={food.homemade} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-extrabold">{label(shelfLife)}</span>
          <span className="block text-[13px] font-semibold text-ink-2">
            <b className="font-extrabold text-ink-3">
              {shelfLifeLabel(prediction.days, prediction, t)}
            </b>
            {" · "}
            {estimateReason(prediction, categoryName(food.category), t)}
          </span>
        </span>
        <Icon name="chevronRight" className="shrink-0 text-ink-2" />
      </button>
    </li>
  );
}

/**
 * A tap on how long a food keeps in one place: the days and why, a number of days to fix over any
 * estimate, and Vergessen for what the sheet shows: fixed days, else learned dates. Each change
 * offers undo.
 */
export function ShelfLifeSheet({
  householdId,
  shelfLife,
  onClose,
  toFood = true,
}: {
  householdId: string;
  shelfLife: ShelfLife;
  onClose: () => void;
  /** Offers the food's page, for a sheet opened from somewhere else. */
  toFood?: boolean;
}) {
  const { t } = useTranslation();
  const name = useName();
  const label = useShelfLifeName();
  const categoryName = useCategoryName(householdId);
  const undoable = useUndoable(householdId);
  const { food, location, prediction } = shelfLife;
  const fixed = prediction.source === "fixed";
  const [days, setDays] = useState(prediction.days);
  const category = categoryName(food.category);
  // Vergessen takes away the top layer, so the hint says what is left under it.
  const forget = !fixed ? "learned" : prediction.learnedFrom > 0 ? "fixedOverLearned" : "fixed";
  const change = (command: Command, message: string) => {
    onClose();
    undoable(command, message);
  };
  return (
    <Sheet label={label(shelfLife)} onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto">
        <div className="mx-1">
          <span className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
            {t("remembers.kind.shelf_life")} · {location.name}
          </span>
          <h2 className="m-0 mt-0.5 text-[21px] font-extrabold leading-tight break-words">
            {name(food.names)}
          </h2>
        </div>
        <div className="flex items-center gap-3 rounded-2xl bg-card p-3.5">
          <Tile short={food.short} icon={food.icon} tile={food.tile} homemade={food.homemade} />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
              {t("remembers.keeps")}
            </span>
            <span className="block text-xl font-extrabold">
              {shelfLifeLabel(prediction.days, prediction, t)}
            </span>
            <span className="block text-[13px] font-semibold text-ink-2">
              {estimateReason(prediction, category, t)}
            </span>
          </span>
        </div>
        <p className="mx-1 my-0 text-sm font-semibold text-ink-2">
          {t(`shelfLife.story.${prediction.source}`, { count: prediction.learnedFrom, category })}
        </p>
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
          <span className="text-base font-extrabold">{t("shelfLife.fixTo")}</span>
          <span className="flex items-center gap-2">
            <Stepper
              value={days}
              onChange={setDays}
              max={MAX_FIXED_DAYS}
              fewer={t("shelfLife.fewer")}
              more={t("shelfLife.more")}
            />
            <span className="text-base font-extrabold">
              {t("shelfLife.daysUnit", { count: days })}
            </span>
          </span>
        </div>
        <PrimaryButton
          disabled={fixed && days === prediction.days}
          onClick={() =>
            change(
              setShelfLifeCommand(shelfLife, days),
              t("shelfLife.fixed", {
                name: label(shelfLife),
                duration: t("badge.days", { count: days }),
              }),
            )
          }
        >
          {t("shelfLife.set")}
        </PrimaryButton>
        <div className="flex flex-col gap-1.5">
          {toFood && (
            <Link
              to="/h/$householdId/food/$foodId"
              params={{ householdId, foodId: food.id }}
              className="pressable flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3.5 py-2 text-base font-extrabold text-brand-ink no-underline"
            >
              <Icon name="chevronRight" />
              <span className="min-w-0 flex-1">{t("remembers.toFood")}</span>
            </Link>
          )}
          {prediction.source !== "built_in" && (
            <SheetButton
              icon="bin"
              tone="text-danger-ink"
              hint={t(`shelfLife.forget.${forget}`)}
              onClick={() =>
                change(
                  fixed ? setShelfLifeCommand(shelfLife, null) : forgetShelfLifeCommand(shelfLife),
                  t("remembers.forgotten", { name: label(shelfLife) }),
                )
              }
            >
              {t("remembers.forget")}
            </SheetButton>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mt-1 -mb-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}

/**
 * How long the food keeps in each place it is stocked or usually kept, and why Speis thinks so. A
 * tap opens the place's shelf life, to fix it.
 */
export function KeepsFor({
  householdId,
  food,
  lots,
}: {
  householdId: string;
  food: FoodChoice;
  lots: readonly StockItem[];
}) {
  const { t } = useTranslation();
  const categoryName = useCategoryName(householdId);
  const locations = useHousehold(householdId).data?.locations ?? [];
  const [openPlace, setOpenPlace] = useState<string | null>(null);
  const lines = shelfLivesOf(food, locations).filter(
    ({ location }) =>
      location.id === food.defaultLocationId || lots.some((lot) => lot.location.id === location.id),
  );
  const open = lines.find((line) => line.location.id === openPlace);
  if (lines.length === 0) return null;
  return (
    <>
      <ul className="-mt-3 -mb-1 flex list-none flex-col p-0 text-[13px] font-semibold text-ink-3">
        {lines.map((line) => (
          <li key={line.location.id}>
            <button
              type="button"
              onClick={() => setOpenPlace(line.location.id)}
              className="pressable flex min-h-8 w-full items-center gap-2 rounded-lg text-left"
            >
              <Icon name="calendar" size={15} className="shrink-0" />
              <span className="min-w-0 flex-1">
                {t("detail.keeps", {
                  duration: shelfLifeLabel(line.prediction.days, line.prediction, t),
                  place: line.location.name,
                  reason: estimateReason(line.prediction, categoryName(food.category), t),
                })}
              </span>
              <Icon name="chevronRight" size={15} className="shrink-0" />
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <ShelfLifeSheet
          householdId={householdId}
          shelfLife={open}
          toFood={false}
          onClose={() => setOpenPlace(null)}
        />
      )}
    </>
  );
}
