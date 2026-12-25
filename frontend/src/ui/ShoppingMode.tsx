import { Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import type { ShoppingItem, ShoppingTrip } from "./model";
import { Checkbox, EmptyState, PageTitle, SkeletonList, Tile } from "./parts";
import { ShoppingAdd } from "./ShoppingAdd";
import { ClaimButton, ClaimedBy, useShoppingEntry } from "./ShoppingEntry";
import { useTripLine } from "./ShoppingTrip";
import type { Aisle } from "./useAisles";

const LINGER_MS = 600;

/** Keeps ticked entries in place until the ticking pauses, so no row moves under the next tap. */
function useLinger() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const timer = useRef<number>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const linger = useCallback((id: string) => {
    setIds((current) => new Set(current).add(id));
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIds(new Set()), LINGER_MS);
  }, []);
  return { ids, linger };
}

/** The list while you are at the store: large rows to tick, and nothing to plan with. */
export function ShoppingMode({
  householdId,
  items,
  loading,
  split,
  trips,
  live,
  busy,
  onDone,
  onUnpack,
}: {
  householdId: string;
  items: ShoppingItem[];
  loading: boolean;
  split: (open: ShoppingItem[]) => Aisle[];
  /** Everyone at the store, you included. */
  trips: ShoppingTrip[];
  /** What the others just changed. */
  live: ReactNode;
  busy: boolean;
  onDone: () => void;
  onUnpack: () => void;
}) {
  const { t } = useTranslation();
  const { ids, linger } = useLinger();
  const company = trips.length > 1;
  const line = useTripLine(trips);
  const [adding, setAdding] = useState(false);
  const [showBasket, setShowBasket] = useState(false);
  useLayoutEffect(() => window.scrollTo({ top: 0, behavior: "instant" }), []);

  const inBasket = items.filter((item) => item.checked).length;
  const left = items.length - inBasket;
  const open = items.filter((item) => !item.checked || ids.has(item.id));
  const basket = items.filter((item) => item.checked && !ids.has(item.id));
  const allDone = items.length > 0 && open.length === 0;
  const row = (item: ShoppingItem) => (
    <ModeRow key={item.id} item={item} householdId={householdId} claims={company} onTick={linger} />
  );

  return (
    <>
      <header data-shopping-mode data-live data-motion="still" className="shopping-mode-head">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <PageTitle>
              {left > 0
                ? t("shopping.mode.left", { count: left })
                : t(items.length > 0 ? "shopping.mode.allInBasket" : "shopping.title")}
            </PageTitle>
            {items.length > 0 && (
              <p role="status" className="m-0 text-note font-bold text-ink-2 tabular-nums">
                {t("shopping.basketProgress", { count: inBasket, total: items.length })}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onDone}
            className="pressable action-secondary action-inline shrink-0"
          >
            {t("shopping.trip.done")}
          </button>
        </div>
        {items.length > 0 && (
          <div
            aria-hidden="true"
            className="h-2 overflow-hidden rounded-full bg-[var(--progress-track)]"
          >
            <div
              className="h-full origin-left bg-brand motion-safe:transition-transform motion-safe:duration-300"
              style={{ transform: `scaleX(${inBasket / items.length})` }}
            />
          </div>
        )}
        {company && <p className="m-0 text-note font-bold text-brand-ink">{line}</p>}
        {live}
      </header>

      {adding && <ShoppingAdd householdId={householdId} autoFocus />}

      {loading && <SkeletonList count={5} />}
      {!loading && items.length === 0 && (
        <EmptyState icon="basket" title={t("shopping.emptyTitle")} body={t("shopping.empty")} />
      )}
      {allDone && (
        <EmptyState
          icon="basket"
          title={t("shopping.mode.doneTitle")}
          body={t("shopping.mode.doneBody")}
        >
          <Link
            to="/h/$householdId/add"
            params={{ householdId }}
            search={{ basket: true }}
            onClick={onUnpack}
            className="pressable action-primary w-full"
          >
            {t("shopping.unpackNow")}
          </Link>
        </EmptyState>
      )}
      {open.length > 0 && (
        <div className="overflow-hidden surface-group">
          {split(open).map(({ key, title, rows }) => (
            <section key={key} data-motion className="border-line border-t first:border-t-0">
              {title && (
                <h2 className="m-0 px-3.5 pt-3 text-control font-extrabold text-brand-ink">
                  {title}
                </h2>
              )}
              {rows.map(row)}
            </section>
          ))}
        </div>
      )}
      {!adding && (
        <button
          type="button"
          onClick={() => {
            window.scrollTo({ top: 0, behavior: "instant" });
            setAdding(true);
          }}
          className="pressable action-outline action-compact w-full"
        >
          <Icon name="plus" size={20} />
          {t("shopping.mode.forgot")}
        </button>
      )}
      {basket.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-line bg-basket">
          <h2 className="m-0">
            <button
              type="button"
              aria-expanded={showBasket}
              onClick={() => setShowBasket(!showBasket)}
              className="flex min-h-13 w-full items-center justify-between gap-2 px-3.5 text-control font-extrabold text-brand-ink focus-visible:-outline-offset-2"
            >
              {t("shopping.basket")} · {basket.length}
              <Icon name={showBasket ? "chevronUp" : "chevronDown"} size={20} />
            </button>
          </h2>
          {showBasket && basket.map(row)}
        </section>
      )}
    </>
  );
}

function ModeRow({
  item,
  householdId,
  claims,
  onTick,
}: {
  item: ShoppingItem;
  householdId: string;
  /** Someone else is at the store too, so you split the list. */
  claims: boolean;
  onTick: (id: string) => void;
}) {
  const { food, label, toggle } = useShoppingEntry(householdId, item, onTick);
  return (
    <div
      data-shopping={item.id}
      data-motion
      className="border-divider border-t first-of-type:border-t-0"
    >
      <Checkbox
        size="lg"
        checked={item.checked}
        onChange={toggle}
        label={label}
        className="flex min-h-17 cursor-pointer items-center gap-3.5 px-3.5 py-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus has-[:focus-visible]:-outline-offset-2"
      >
        {food && (
          <Tile
            short={food.short}
            icon={food.icon}
            variant={item.variant}
            tile={food.tile}
            size="lg"
            homemade={food.homemade}
          />
        )}
        <span className="min-w-0 flex-1">
          <span
            className={`block break-words hyphens-auto text-lg font-extrabold leading-snug ${item.checked ? "text-ink-2 line-through" : ""}`}
          >
            {item.name}
          </span>
          {!item.checked && item.claimedBy && <ClaimedBy member={item.claimedBy} />}
        </span>
        {item.units > 1 && (
          <span className="shrink-0 rounded-full bg-brand-soft px-3 py-0.5 text-lg font-extrabold text-brand-ink tabular-nums">
            ×{item.units}
          </span>
        )}
      </Checkbox>
      {claims && !item.checked && (!item.claimedBy || item.claimedBy.isYou) && (
        <div className={`-mt-1 pb-3 ${food ? "pl-[118px]" : "pl-15"}`}>
          <ClaimButton
            item={item}
            householdId={householdId}
            className={item.claimedBy ? "-mx-2" : ""}
          />
        </div>
      )}
    </div>
  );
}
