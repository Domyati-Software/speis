import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { MAX_UNITS } from "../data/apply";
import { isCounted } from "../data/map";
import { Stepper } from "../recipes/CookSheet";
import { Icon } from "./Icon";
import type { ShoppingItem, StockItem } from "./model";
import { LevelBars, Pill, PrimaryButton, Tile, useBadge, useLotName } from "./parts";
import { countLabel } from "./StockCard";
import { planShoppingStockCommands, type ShoppingStockCheck } from "./shoppingStockCheck";
import { useUndoable } from "./toast";

const PREVIEW_LOTS = 4;

export function ShoppingStockSheet({
  householdId,
  check,
  alreadyListed,
  otherUnits,
  onClose,
}: {
  householdId: string;
  check: ShoppingStockCheck;
  alreadyListed?: ShoppingItem;
  otherUnits: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const undoable = useUndoable(householdId);
  const { food, variant, lots, quantity } = check;
  const name = useLotName()(food, variant);
  const [remaining, setRemaining] = useState<Record<string, number>>({});
  const [minimum, setMinimum] = useState(food.minQuantity);
  const [expanded, setExpanded] = useState(false);
  const total = lots.reduce((sum, lot) => sum + lot.units, 0);
  const single = total === 1;
  const title = single
    ? t("shopping.stock.last", { name })
    : t("shopping.stock.several", { count: total, name });
  const allGone = () => Object.fromEntries(lots.map((lot) => [lot.id, 0]));

  function submit(addToList: boolean, remainingByLotId = remaining) {
    const commands = planShoppingStockCommands({
      ...check,
      remainingByLotId,
      nextMinQuantity: minimum,
      addToList,
      alreadyListed,
      otherUnits,
    });
    const removed = lots.reduce(
      (sum, lot) => sum + lot.units - (remainingByLotId[lot.id] ?? lot.units),
      0,
    );
    const message = !addToList
      ? t("shopping.stock.saved", { name })
      : removed > 0
        ? t("shopping.stock.removed", { name, count: removed })
        : t("shopping.added", { name });
    onClose();
    undoable(commands, message);
  }

  return (
    <Sheet label={title} onClose={onClose}>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex items-center gap-3 pt-1.5">
          <Tile
            short={food.short}
            icon={food.icon}
            tile={food.tile}
            homemade={food.homemade}
            count={total}
          />
          <div className="min-w-0 flex-1">
            <h2 className="m-0 break-words text-xl font-extrabold leading-tight">{title}</h2>
            <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
              {t(single ? "shopping.stock.oneLeft" : "shopping.stock.review")}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("common.cancel")}
            onClick={onClose}
            className="pressable flex size-10 shrink-0 items-center justify-center self-start rounded-full bg-card text-ink-2"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="shrink-0 overflow-hidden rounded-2xl bg-card px-3">
          {lots.length >= 2 && (
            <div className="flex items-center justify-between border-divider border-b text-sm font-extrabold">
              {t("shopping.stock.lots", { count: lots.length })}
              <button
                type="button"
                className="pressable min-h-10 text-brand-ink"
                onClick={() => setRemaining(allGone())}
              >
                {t("shopping.stock.allGone")}
              </button>
            </div>
          )}
          <div className="max-h-[40dvh] divide-y divide-divider overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {(expanded ? lots : lots.slice(0, PREVIEW_LOTS)).map((lot) => (
              <LotRow
                key={lot.id}
                lot={lot}
                single={single}
                remaining={remaining[lot.id] ?? lot.units}
                onChange={(value) => setRemaining((current) => ({ ...current, [lot.id]: value }))}
              />
            ))}
          </div>
          {lots.length > PREVIEW_LOTS && (
            <button
              type="button"
              aria-expanded={expanded}
              className="pressable min-h-11 w-full border-divider border-t text-sm font-extrabold text-brand-ink"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? t("shopping.stock.fewer")
                : t("shopping.stock.more", { count: lots.length - PREVIEW_LOTS })}
            </button>
          )}
        </div>
        <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 rounded-2xl bg-card px-3 text-sm font-bold">
          {minimum === 0 ? (
            <>
              <span className="text-ink-2">{t("shopping.stock.off")}</span>
              <button
                type="button"
                className="pressable min-h-9 rounded-full bg-brand-soft px-3 font-extrabold text-brand-ink"
                onClick={() => setMinimum(Math.min(MAX_UNITS, food.packSize ?? total + quantity))}
              >
                {t("shopping.stock.setMin")}
              </button>
            </>
          ) : (
            <>
              <span>
                {t(isCounted(food) ? "shopping.stock.keepPieces" : "shopping.stock.keep")}
              </span>
              <Stepper
                compact
                value={minimum}
                onChange={setMinimum}
                min={0}
                max={MAX_UNITS}
                fewer={t("detail.keepFewer")}
                more={t("detail.keepMore")}
              />
            </>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-2">
        <PrimaryButton onClick={() => submit(true, single ? allGone() : remaining)}>
          {t(single ? "shopping.stock.ranOut" : "shopping.stock.add")}
        </PrimaryButton>
        <button
          type="button"
          className="pressable min-h-12 rounded-2xl border border-line bg-card px-3 text-base font-extrabold text-brand-ink"
          onClick={() => submit(single)}
        >
          {t(single ? "shopping.stock.buyMore" : "shopping.stock.skip")}
        </button>
        {single && (
          <button
            type="button"
            className="pressable min-h-11 text-sm font-extrabold text-ink-2"
            onClick={() => submit(false)}
          >
            {t("shopping.stock.enough")}
          </button>
        )}
      </div>
    </Sheet>
  );
}

function LotRow({
  lot,
  remaining,
  onChange,
  single,
}: {
  lot: StockItem;
  remaining: number;
  onChange: (units: number) => void;
  single: boolean;
}) {
  const { t } = useTranslation();
  const badge = useBadge()(lot);
  return (
    <div className="flex items-center justify-between gap-2 py-2">
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 text-xs font-bold">
        <div className="flex max-w-full flex-wrap items-center gap-1">
          <span className="truncate rounded-full bg-chip px-2 py-0.5 text-chip-ink">
            {lot.location.name}
          </span>
          {lot.variant && <span className="break-words">{lot.variant}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1 text-ink-2">
          {lot.counted ? (
            countLabel(t, lot)
          ) : (
            <>
              {lot.units > 1 && <span>×{lot.units}</span>}
              {t(lot.openedOn ? "actions.open" : "stock.sealed")}
              <LevelBars level={lot.level} />
            </>
          )}
          {!single && <Pill badge={badge} />}
        </div>
      </div>
      {single ? (
        <Pill badge={badge} />
      ) : lot.units === 1 ? (
        <fieldset
          aria-label={lot.location.name}
          className="m-0 flex shrink-0 rounded-xl border-0 bg-canvas p-1"
        >
          {[1, 0].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={remaining === value}
              onClick={() => onChange(value)}
              className={`min-h-9 rounded-[9px] px-2 text-[13px] font-extrabold ${remaining === value ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
            >
              {t(value ? "shopping.stock.still" : "shopping.stock.gone")}
            </button>
          ))}
        </fieldset>
      ) : (
        <Stepper
          compact
          value={remaining}
          min={0}
          max={lot.units}
          onChange={onChange}
          fewer={t("add.fewer")}
          more={t("add.more")}
        />
      )}
    </div>
  );
}
