import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useImpact } from "../data/queries";
import { BottomSheet } from "./BottomSheet";
import { formatMoney } from "./impactFormat";
import { daysBetween, relativeDay, type ShoppingItem, type StockItem } from "./model";
import {
  AutoRestockControl,
  PrimaryButton,
  Stepper,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "./parts";
import { countLabel } from "./StockCard";
import { planShoppingStockCommands, type ShoppingStockCheck } from "./shoppingStockCheck";
import { useUndoable } from "./toast";

const PREVIEW_LOTS = 4;
const LAST_OPTIONS = ["ranOut", "buyMore", "enough"] as const;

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
  const { food, variant, lots } = check;
  const name = useLotName()(food, variant);
  const [remaining, setRemaining] = useState<Record<string, number>>({});
  const [minimum, setMinimum] = useState(food.minQuantity);
  const [decision, setDecision] = useState<(typeof LAST_OPTIONS)[number] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const total = lots.reduce((sum, lot) => sum + lot.units, 0);
  const single = total === 1 ? lots[0] : undefined;
  const manyLots = lots.length > PREVIEW_LOTS;
  const left = lots.reduce((sum, lot) => sum + (remaining[lot.id] ?? lot.units), 0);
  const subtitle = single
    ? t("shopping.stock.oneLeft", { location: single.location.name })
    : manyLots
      ? t(expanded ? "shopping.stock.scroll" : "shopping.stock.expand", { count: lots.length })
      : t("shopping.stock.review");
  const title = single
    ? t("shopping.stock.last", { name })
    : t("shopping.stock.several", { count: left, name });
  const allGone = () => Object.fromEntries(lots.map((lot) => [lot.id, 0]));

  function submit(addToList: boolean, ranOut = false) {
    const commands = planShoppingStockCommands({
      ...check,
      remainingByLotId: ranOut ? allGone() : remaining,
      nextMinQuantity: minimum,
      addToList,
      alreadyListed,
      otherUnits,
    });
    const removed = ranOut ? total : total - left;
    const skipped = commands.find((command) => command.type === "avoid_duplicate");
    const message = skipped ? (
      <SavingsMessage householdId={householdId} eventId={skipped.id} name={name} />
    ) : removed > 0 ? (
      t("shopping.stock.removed", { name, count: removed })
    ) : (
      t("shopping.added", { name })
    );
    onClose();
    undoable(commands, message);
  }

  return (
    <BottomSheet
      label={title}
      onClose={onClose}
      footer={
        single ? (
          <PrimaryButton
            disabled={!decision}
            onClick={() => submit(decision !== "enough", decision === "ranOut")}
          >
            {t("shopping.stock.save")}
          </PrimaryButton>
        ) : (
          <>
            <PrimaryButton size="sm" onClick={() => submit(true)}>
              {t("shopping.stock.add")}
            </PrimaryButton>
            <button
              type="button"
              className="pressable min-h-11 rounded-2xl border border-line bg-card px-4 text-sm font-semibold text-brand-ink"
              onClick={() => submit(false)}
            >
              {t("shopping.stock.skip")}
            </button>
          </>
        )
      }
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <div className="flex shrink-0 items-center gap-3">
          <Tile
            size="category"
            short={food.short}
            icon={single ? food.icon : null}
            tile={food.tile}
            homemade={food.homemade}
          />
          <div className="min-w-0 flex-1">
            <h2 className="[overflow-wrap:anywhere]" aria-live="polite">
              {title}
            </h2>
            <p className="mt-1 text-xs text-ink-2">{subtitle}</p>
          </div>
        </div>
        {single ? (
          <fieldset className="flex shrink-0 flex-col gap-2" aria-label={title}>
            {LAST_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={decision === option}
                onClick={() => setDecision(option)}
                className="pressable flex min-h-12 items-center gap-3 rounded-2xl border border-line bg-card px-4 py-2 text-left text-sm font-semibold aria-pressed:border-brand-ink aria-pressed:bg-brand-soft aria-pressed:text-brand-ink"
              >
                <span
                  aria-hidden="true"
                  className={`size-4 shrink-0 rounded-full border ${decision === option ? "border-[5px] border-brand-ink" : "border-ink-3"}`}
                />
                {t(`shopping.stock.${option}`)}
              </button>
            ))}
          </fieldset>
        ) : (
          <>
            <div className="-mb-1.5 flex shrink-0 items-center justify-between px-1 text-xs font-semibold">
              <span className="uppercase tracking-wider text-ink-3">
                {manyLots
                  ? t("shopping.stock.lots", { count: lots.length })
                  : t("shopping.stock.home")}
              </span>
              {lots.length >= 2 && (
                <button
                  type="button"
                  className="pressable -my-2 py-2 text-xs text-brand-ink"
                  onClick={() => setRemaining(allGone())}
                >
                  {t("shopping.stock.allGone")}
                </button>
              )}
            </div>
            <div className="flex min-h-32 max-h-[42dvh] flex-col overflow-hidden rounded-2xl bg-card">
              <div className="divide-y divide-divider overflow-y-auto overscroll-contain">
                {(expanded ? lots : lots.slice(0, PREVIEW_LOTS)).map((lot) => (
                  <LotRow
                    key={lot.id}
                    lot={lot}
                    remaining={remaining[lot.id] ?? lot.units}
                    onChange={(value) =>
                      setRemaining((current) => ({ ...current, [lot.id]: value }))
                    }
                  />
                ))}
              </div>
              {manyLots && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  className="pressable w-full shrink-0 border-t border-divider py-2.5 text-center text-xs font-semibold text-brand-ink"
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
        <AutoRestockControl value={minimum} onChange={setMinimum} />
      </div>
    </BottomSheet>
  );
}

function SavingsMessage({
  householdId,
  eventId,
  name,
}: {
  householdId: string;
  eventId: string;
  name: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const impact = useImpact(householdId, "month").data;
  const save = impact?.biggest_saves.find((entry) => entry.id === eventId);
  return impact && save
    ? t("shopping.stock.savedAmount", {
        name,
        price: formatMoney(save.value_cents, impact.currency, language, !save.exact),
      })
    : t("shopping.stock.saved", { name });
}

function LotRow({
  lot,
  remaining,
  onChange,
}: {
  lot: StockItem;
  remaining: number;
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
              <span className="text-sm font-semibold [overflow-wrap:anywhere]">{lot.variant}</span>
              {lot.openedOn && (
                <span className="rounded-full bg-chip px-1.5 py-0.5 text-[11px] font-bold text-chip-ink">
                  {t("shopping.stock.open")}
                </span>
              )}
            </div>
            <div className="text-xs text-ink-2">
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
              {lot.counted
                ? countLabel(t, lot)
                : lot.openedOn
                  ? t("stock.openedWhenCap", {
                      when: relativeDay(lot.openedOn, today, t, language),
                    })
                  : t("stock.sealed")}
              {lot.units > 1 && (
                <span>
                  · {remaining}/{lot.units}
                </span>
              )}
            </div>
          </>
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
              className={`min-h-8 rounded-[9px] px-2 text-xs font-semibold ${remaining === value ? "bg-card text-brand-ink shadow-xs" : "text-ink-3"}`}
            >
              {t(value ? "shopping.stock.still" : "shopping.stock.gone")}
            </button>
          ))}
        </fieldset>
      ) : (
        <Stepper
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
