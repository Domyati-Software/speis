import { useTranslation } from "react-i18next";
import { useFoodMap } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { ShoppingItem, StockItem } from "../ui/model";
import { listMotion } from "../ui/motion";
import { SectionTitle, Tile, useLotKind, useLotName } from "../ui/parts";
import { useExpiryLine, VariantMissing } from "./DraftForm";
import { Sheet } from "./FoodSearch";
import { ReplacementPrompt } from "./ReplacementPrompt";
import { type SessionEntry, variantMissing } from "./unpack";

export function ShoppingChoices({
  title,
  items,
  householdId,
  onPick,
}: {
  title: string;
  items: readonly ShoppingItem[];
  householdId: string;
  onPick: (item: ShoppingItem) => void;
}) {
  const foods = useFoodMap(householdId);
  return (
    <fieldset aria-label={title} className="m-0 min-w-0 border-0 p-0">
      <div className="mx-1 mb-2 flex items-center justify-between font-extrabold">
        <span>{title}</span>
        <span className="rounded-full bg-chip px-2.5 py-0.5 text-[13px] tabular-nums">
          {items.length}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {items.map((item) => {
          const food = item.foodId ? foods?.get(item.foodId) : undefined;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onPick(item)}
              className="pressable food-row flex min-h-12 min-w-0 items-center gap-2 rounded-2xl px-1.5 py-1 text-left text-sm font-bold text-ink"
            >
              <span aria-hidden="true">
                {food ? (
                  <Tile
                    size="sm"
                    short={food.short}
                    icon={food.icon}
                    variant={item.variant}
                    tile={food.tile}
                    homemade={food.homemade}
                  />
                ) : (
                  <span className="grid size-[34px] place-items-center rounded-[10px] bg-chip text-ink-3">
                    <Icon name="basket" size={18} />
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {item.name}
                {item.units > 1 && ` ×${item.units}`}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function UnpackList({
  householdId,
  entries,
  replaced,
  onEdit,
  onNotThis,
  onRemove,
}: {
  householdId: string;
  entries: readonly SessionEntry[];
  /** The older lot a row's purchase probably replaced, by the row's id. */
  replaced: ReadonlyMap<string, StockItem>;
  onEdit: (entry: SessionEntry) => void;
  /** The newest row, when a remembered code added it unseen, offers "Nicht das?". */
  onNotThis: (entry: SessionEntry) => void;
  onRemove: (entry: SessionEntry) => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const line = useExpiryLine();
  const live = [...entries].filter((e) => !e.undone).reverse();
  const allStaged = live.length > 0 && live.every((e) => e.staged);
  const latest = live[0]?.staged ? undefined : live[0]?.id;

  return (
    <div className="flex flex-col gap-1.5">
      <SectionTitle count={live.length}>
        {t(allStaged ? "flows.add.fromBasket" : "flows.add.scanned")}
      </SectionTitle>
      <ul ref={listMotion} className="m-0 flex list-none flex-col gap-1.5 p-0">
        {live.map((entry) => {
          const foodName = lotName(entry.food, entry.variant);
          const meta = [lotKind(entry.food, entry.variant), ...line(entry), entry.location.name]
            .filter(Boolean)
            .join(" · ");
          const isLatest = entry.id === latest;
          const unnamed = variantMissing(entry.food, entry.variant);
          const fixable = isLatest && entry.remembered && !unnamed;
          const older = replaced.get(entry.id);
          return (
            <li
              key={entry.id}
              data-motion
              className={`rounded-[14px] border-[1.5px] bg-card ${isLatest ? "border-brand" : "border-transparent"}`}
            >
              <div className="flex min-h-14 items-center gap-1 pr-1.5">
                <button
                  type="button"
                  onClick={() => onEdit(entry)}
                  className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 py-1.5 pr-1 pl-3 text-left"
                >
                  <Tile
                    short={entry.food.short}
                    icon={entry.food.icon}
                    variant={entry.variant}
                    tile={entry.food.tile}
                    size="md"
                    homemade={entry.food.homemade}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 font-extrabold">
                      <span className="truncate">{foodName}</span>
                      {entry.units > 1 && (
                        <span className="text-sm text-brand-ink">×{entry.units}</span>
                      )}
                    </span>
                    <span className="mt-0.5 flex min-w-0 gap-1 text-xs font-semibold text-ink-2">
                      <span className="min-w-0 truncate">{meta}</span>
                      {/* Read after the details, as on the other rows; shown first, so it fits. */}
                      {isLatest && !unnamed && (
                        <span className="order-first inline-flex shrink-0 items-center gap-0.5 font-extrabold text-brand-ink">
                          <Icon name="check" size={12} />
                          {t("flows.add.justNow")} ·
                        </span>
                      )}
                    </span>
                  </span>
                  {unnamed ? (
                    <VariantMissing />
                  ) : !isLatest && entry.estimated ? (
                    <span className="inline-flex min-h-11 shrink-0 items-center text-[13px] font-extrabold text-brand-ink">
                      {t("flows.setDate.setDate")}
                    </span>
                  ) : null}
                </button>
                {fixable && (
                  <button
                    type="button"
                    onClick={() => onNotThis(entry)}
                    aria-label={t("fix.notThis", { food: lotName(entry.food, null) })}
                    className="pressable inline-flex min-h-11 shrink-0 items-center rounded-xl bg-brand-soft px-3 text-[13px] font-extrabold text-brand-ink"
                  >
                    {t("add.notThis")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRemove(entry)}
                  aria-label={t("flows.add.removeEntry", { name: foodName })}
                  className="pressable flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-3 hover:text-danger-ink"
                >
                  <Icon name="bin" size={18} />
                </button>
              </div>
              {older && (
                <ReplacementPrompt
                  householdId={householdId}
                  item={older}
                  className="border-divider border-t px-3 pt-2.5 pb-3"
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SessionList({
  entries,
  onUndo,
  onClose,
}: {
  entries: readonly SessionEntry[];
  onUndo: (entry: SessionEntry) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const line = useExpiryLine();
  return (
    <Sheet label={t("flows.add.scanned")} onClose={onClose}>
      <div className="flex items-center justify-between">
        <h2 className="sheet-title">{t("flows.add.scanned")}</h2>
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-xl px-2 font-extrabold text-brand-ink"
        >
          {t("common.done")}
        </button>
      </div>
      <ul className="m-0 flex list-none flex-col overflow-y-auto rounded-2xl bg-card p-0">
        {[...entries].reverse().map((entry) => (
          <li
            key={entry.id}
            className="flex min-h-14 items-center gap-3 border-divider border-t px-3.5 first:border-t-0"
          >
            <Tile
              short={entry.food.short}
              icon={entry.food.icon}
              variant={entry.variant}
              tile={entry.food.tile}
              size="md"
              homemade={entry.food.homemade}
              count={entry.units}
            />
            <span className={`min-w-0 flex-1 ${entry.undone ? "text-ink-2 line-through" : ""}`}>
              <span className="block line-clamp-2 break-words hyphens-auto font-bold leading-snug">
                {lotName(entry.food, entry.variant)}
              </span>
              <span className="block truncate text-xs font-semibold text-ink-2">
                {[...line(entry), entry.location.name].join(" · ")}
              </span>
            </span>
            {entry.undone ? (
              <span className="text-xs font-bold text-ink-2">{t("add.undone")}</span>
            ) : (
              <button
                type="button"
                onClick={() => onUndo(entry)}
                className="pressable inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-sm font-extrabold text-brand-ink"
              >
                <Icon name="undo" size={16} />
                {t("common.undo")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
