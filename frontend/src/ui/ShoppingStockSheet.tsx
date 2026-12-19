import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { MAX_UNITS } from "../data/apply";
import type { RemovalOutcome } from "../data/commands";
import { isCounted } from "../data/map";
import { useFoodMap, useStock } from "../data/queries";
import { assessLot, buildDriftIndex } from "./drift";
import { Icon } from "./Icon";
import { formatMoney } from "./impactFormat";
import { daysBetween, relativeDay, type StockItem } from "./model";
import {
  LevelBars,
  Pill,
  PrimaryButton,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "./parts";
import { SplitQuantities } from "./SplitQuantities";
import { Stepper } from "./Stepper";
import { countLabel } from "./StockCard";
import {
  type LotDraft,
  resizeOutcome,
  type ShoppingAction,
  type ShoppingStockCheck,
  shoppingStockCommand,
} from "./shoppingStockCheck";
import { useUndoable } from "./toast";

const PREVIEW_LOTS = 4;

export function ShoppingStockSheet({
  householdId,
  check,
  onClose,
}: {
  householdId: string;
  check: ShoppingStockCheck;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const undoable = useUndoable(householdId);
  const { food, variant, lots, quantity } = check;
  const language = useLanguage();
  const today = useToday();
  const allStock = useStock(householdId).data ?? lots;
  const foodsById = useFoodMap(householdId);
  const driftIndex = useMemo(() => buildDriftIndex(allStock), [allStock]);
  const foodFacts = foodsById?.get(food.id) ?? food;
  const lastSeenDays = (lot: StockItem): number | null => {
    const assessment = assessLot(lot, driftIndex, foodFacts, today);
    return assessment.unsure ? assessment.seenDays : null;
  };
  const name = useLotName()(food, variant);
  const [drafts, setDrafts] = useState(new Map<string, LotDraft>());
  const update = (id: string, remaining: number, outcome: RemovalOutcome) =>
    setDrafts((current) => new Map(current).set(id, { remaining, outcome }));
  const [minimum, setMinimum] = useState(food.minQuantity);
  const [expanded, setExpanded] = useState(false);
  const total = lots.reduce((sum, lot) => sum + lot.units, 0);
  const single = total === 1;
  const manyLots = lots.length > PREVIEW_LOTS;
  const left = lots.reduce((sum, lot) => sum + (drafts.get(lot.id)?.remaining ?? lot.units), 0);
  const subtitle = manyLots
    ? t(expanded ? "shopping.stock.scroll" : "shopping.stock.expand", { count: lots.length })
    : t("shopping.stock.review");
  const title = single
    ? t("shopping.stock.last", { name })
    : t("shopping.stock.several", { count: total, name });
  const visible = expanded ? lots.length : PREVIEW_LOTS;

  function submit(action: ShoppingAction) {
    const command = shoppingStockCommand(check, drafts, minimum, action, visible);
    const removed = action === "ranOut" || action === "spoiled" ? total : total - left;
    onClose();
    if (command.purchase?.action === "skip") {
      undoable(command, {
        message: t("shopping.stock.skipped", { name }),
        onSaving: (saving) =>
          t("shopping.stock.savedAmount", {
            name,
            price: formatMoney(saving.value_cents, saving.currency, language, !saving.exact),
          }),
      });
      return;
    }
    const message =
      action === "skip"
        ? t("shopping.stock.updated", { name })
        : removed > 0
          ? t("shopping.stock.removed", { name, count: removed })
          : t("shopping.added", { name });
    undoable(command, message);
  }

  return (
    <Sheet surface="card" label={title} onClose={onClose}>
      <div className="-mt-1 flex min-h-0 flex-col gap-3 overflow-y-auto pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex shrink-0 items-center gap-3 px-0.5">
          <div className="relative uppercase">
            <Tile
              size="category"
              short={food.short}
              icon={single ? food.icon : null}
              variant={lots[0]?.variant}
              tile={food.tile}
              homemade={food.homemade}
            />
            <output
              aria-label={t("shopping.stock.remaining")}
              className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-fill px-1 text-xs font-extrabold text-amber-fill-ink tabular-nums"
            >
              {left}
            </output>
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 break-words text-[18px] font-extrabold leading-tight">{title}</h2>
            {single && lots[0] ? (
              <LastUnit lot={lots[0]} showVariant={!variant} lastSeenDays={lastSeenDays(lots[0])} />
            ) : (
              <p className="mt-0.5 mb-0 text-xs font-semibold text-ink-2">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            aria-label={t("common.cancel")}
            onClick={onClose}
            className="pressable absolute top-0 right-1 flex size-8 items-center justify-center rounded-full text-ink-2"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
        {!single && (
          <>
            <div className="-mb-1.5 flex shrink-0 items-center justify-between px-1 text-xs font-extrabold">
              <span className="uppercase tracking-wider text-ink-3">
                {manyLots
                  ? t("shopping.stock.lots", { count: lots.length })
                  : t("shopping.stock.home")}
              </span>
              {lots.length >= 2 && (
                <button
                  type="button"
                  className="pressable -my-2 py-2 text-brand-ink"
                  onClick={() =>
                    setDrafts(
                      new Map(
                        lots.map((lot) => [
                          lot.id,
                          {
                            remaining: 0,
                            outcome: resizeOutcome(
                              drafts.get(lot.id)?.outcome ?? "gone",
                              lot.units,
                            ),
                          },
                        ]),
                      ),
                    )
                  }
                >
                  {t("shopping.stock.allGone")}
                </button>
              )}
            </div>
            <div className="min-h-14 max-h-[min(260px,40dvh)] divide-y divide-divider overflow-y-auto overscroll-contain rounded-2xl border border-line bg-canvas [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {lots.slice(0, visible).map((lot) => {
                const count = drafts.get(lot.id)?.remaining ?? lot.units;
                const outcome = drafts.get(lot.id)?.outcome ?? "gone";
                const setOutcome = (value: RemovalOutcome) => update(lot.id, count, value);
                return (
                  <div
                    key={lot.id}
                    onClickCapture={(event) => {
                      const row = event.currentTarget;
                      requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
                    }}
                  >
                    <LotRow
                      lot={lot}
                      remaining={count}
                      lastSeenDays={lastSeenDays(lot)}
                      onChange={(value) => {
                        update(lot.id, value, resizeOutcome(outcome, lot.units - value));
                      }}
                    />
                    {count < lot.units && (
                      <RemovalPicker
                        removed={lot.units - count}
                        outcome={outcome}
                        onChange={setOutcome}
                      />
                    )}
                  </div>
                );
              })}
              {manyLots && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  className="pressable w-full bg-canvas py-2.5 text-center text-xs font-extrabold text-brand-ink"
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded
                    ? t("shopping.stock.fewer")
                    : t("shopping.stock.more", { count: lots.length - PREVIEW_LOTS })}
                </button>
              )}
            </div>
          </>
        )}
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-2xl border border-line bg-canvas px-3 py-2 text-xs font-extrabold">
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
              <div>
                {t(isCounted(food) ? "shopping.stock.keepPieces" : "shopping.stock.keep")}
                <div className="text-[11px] font-semibold text-ink-2">
                  {t("shopping.stock.minHint")}
                </div>
              </div>
              <Stepper
                size="pill"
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
      <div className={`grid shrink-0 gap-2 text-balance ${single ? "grid-cols-2" : "grid-cols-1"}`}>
        <PrimaryButton size="sm" onClick={() => submit(single ? "ranOut" : "buy")}>
          {t(single ? "shopping.stock.ranOut" : "shopping.stock.add")}
        </PrimaryButton>
        {single && (
          <button
            type="button"
            className="pressable flex min-h-11 items-center justify-center rounded-2xl border-[1.5px] border-danger-ink/50 bg-danger-ink/10 px-2 text-center text-danger-ink"
            onClick={() => submit("spoiled")}
          >
            <span className="text-[15px] font-extrabold leading-tight">
              {t("shopping.stock.spoiled")}
              <span className="block text-xs font-bold">{t("shopping.stock.replace")}</span>
            </span>
          </button>
        )}
        <button
          type="button"
          className="pressable min-h-11 rounded-2xl border-[1.5px] border-line bg-card px-2 text-sm font-extrabold text-brand-ink"
          onClick={() => submit(single ? "buy" : "skip")}
        >
          {t(single ? "shopping.stock.buyMore" : "shopping.stock.skip")}
        </button>
        {single && (
          <button
            type="button"
            className="pressable min-h-11 rounded-2xl bg-canvas text-sm font-extrabold text-ink-2"
            onClick={() => submit("skip")}
          >
            {t("shopping.stock.enough")}
          </button>
        )}
      </div>
    </Sheet>
  );
}

function RemovalPicker({
  removed,
  outcome,
  onChange,
}: {
  removed: number;
  outcome: RemovalOutcome;
  onChange: (value: RemovalOutcome) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="m-0 min-w-0 border-0 px-3 pb-2.5 pt-0">
      <legend className="mb-1 text-[11px] font-bold text-ink-2">
        {t("detail.fewer", { count: removed })} · {t("detail.whatHappened")}
      </legend>
      <div className="flex items-stretch gap-0.5 rounded-xl bg-track p-0.5">
        {(["eaten", "discarded", "split", "gone"] as const).map((reason) => {
          if (reason === "split" && removed < 2) return null;
          const selected = reason === "split" ? typeof outcome === "object" : outcome === reason;
          return (
            <button
              type="button"
              key={reason}
              aria-pressed={selected}
              onClick={() => {
                if (!selected) onChange(reason === "split" ? { eaten: removed - 1 } : reason);
              }}
              className={`min-h-8 flex-auto rounded-[9px] px-1 text-xs font-bold leading-tight ${selected ? "bg-card text-brand-ink shadow-xs" : "text-ink-3"}`}
            >
              {reason === "split" ? t("detail.split") : t(`actions.${reason}`)}
            </button>
          );
        })}
      </div>
      {typeof outcome === "object" && (
        <SplitQuantities
          compact
          removed={removed}
          eaten={outcome.eaten}
          onChange={(eaten) => onChange({ eaten })}
        />
      )}
    </fieldset>
  );
}

function LotState({ lot }: { lot: StockItem }) {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  if (lot.counted) return countLabel(t, lot);
  return lot.openedOn
    ? t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })
    : t("stock.sealed");
}

function LastUnit({
  lot,
  showVariant,
  lastSeenDays,
}: {
  lot: StockItem;
  showVariant: boolean;
  lastSeenDays: number | null;
}) {
  const { t } = useTranslation();
  const badge = useBadge()(lot);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-bold text-ink-2">
      {showVariant && lot.variant && <span className="break-words">{lot.variant}</span>}
      <span className="truncate rounded-full bg-chip px-2 py-px font-extrabold text-chip-ink">
        {lot.location.name}
      </span>
      <span className="inline-flex items-center gap-1">
        <LotState lot={lot} />
        {!lot.counted && <LevelBars level={lot.level} />}
      </span>
      <Pill badge={badge} />
      {lastSeenDays !== null && (
        <span className="w-full text-[11px] font-semibold text-ink-2">
          {t("shopping.stock.lastSeen", { count: lastSeenDays })}
        </span>
      )}
    </div>
  );
}

function LotRow({
  lot,
  remaining,
  lastSeenDays,
  onChange,
}: {
  lot: StockItem;
  remaining: number;
  lastSeenDays: number | null;
  onChange: (units: number) => void;
}) {
  const { t } = useTranslation();
  const badge = useBadge()(lot);
  const today = useToday();
  const language = useLanguage();
  const days = lot.expiresOn && daysBetween(today, lot.expiresOn);
  const expiry =
    badge.tone === "red" || badge.check || !lot.expiresOn
      ? badge.label
      : (lot.estimated ? "~" : "") +
        (days && days > 1 && days < 7
          ? t(lot.variant ? "shopping.stock.inDays" : "shopping.stock.days", { count: days })
          : relativeDay(lot.expiresOn, today, t, language));
  const date = (
    <span
      className={
        badge.tone === "red" ? "text-danger-ink" : badge.check ? "text-amber-ink" : "text-ink-2"
      }
    >
      {expiry}
    </span>
  );
  return (
    <div className="flex items-center gap-2 px-3 py-2 text-xs">
      <div className="min-w-0 flex-1">
        {lot.variant ? (
          <>
            <div className="flex items-center gap-1.5 font-extrabold">
              <span className="truncate">{lot.variant}</span>
              {lot.openedOn && (
                <span className="rounded-full bg-chip px-1.5 py-0.5 text-[11px] font-bold text-chip-ink">
                  {t("shopping.stock.open")}
                </span>
              )}
            </div>
            <div className="text-[11px] font-semibold text-ink-2">
              {lot.location.name}
              {" · "}
              {date}
              {lot.units > 1 && ` · ${remaining}/${lot.units}`}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-1.5 font-semibold">
              <span className="truncate rounded-full bg-chip px-2 py-px font-extrabold text-chip-ink">
                {lot.location.name}
              </span>
              {date}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1 font-bold">
              <LotState lot={lot} />
              {lot.units > 1 && (
                <span>
                  · {remaining}/{lot.units}
                </span>
              )}
            </div>
          </>
        )}
        {lastSeenDays !== null && (
          <div className="mt-0.5 text-[11px] font-semibold text-ink-2">
            {t("shopping.stock.lastSeen", { count: lastSeenDays })}
          </div>
        )}
      </div>
      {lot.units === 1 ? (
        <fieldset
          aria-label={[lot.variant, lot.location.name, expiry].filter(Boolean).join(" · ")}
          className="m-0 flex shrink-0 rounded-xl border-0 bg-track p-0.5"
        >
          {[1, 0].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={remaining === value}
              onClick={() => onChange(value)}
              className={`rounded-[9px] px-2 py-1 text-xs font-extrabold ${remaining === value ? "bg-card text-brand-ink shadow-xs" : "text-ink-3"}`}
            >
              {t(value ? "shopping.stock.still" : "shopping.stock.gone")}
            </button>
          ))}
        </fieldset>
      ) : (
        <Stepper
          size="pill"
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
