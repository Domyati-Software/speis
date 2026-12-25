import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant } from "../data/apply";
import type { CategoryInfo } from "../data/map";
import { Icon } from "../ui/Icon";
import type { FoodChoice } from "../ui/model";
import { Checkbox, SectionTitle, Tile, useLotKind, useLotName, useName } from "../ui/parts";
import { useExpiryLine, VariantMissing } from "./DraftForm";
import { hintedFood, printedHint, type ReceiptRow } from "./receipt";
import { variantMissing } from "./unpack";

export type FoodLine = Extract<ReceiptRow["line"], { kind: "food" }>;

const highlightedRow = "relative z-20 rounded-2xl bg-card ring-2 ring-inset ring-amber-line";
/** One of the answers to a line without a food. They share one size, so each reads as a button,
 * and only the likeliest is green: the suggestion, or "Wählen" without one. */
const answer =
  "pressable inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border-[1.5px] text-sm font-extrabold";
const likeliest = "border-brand/35 bg-brand-soft text-brand-ink";

function revealTip(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "start" });
}

/** One section of the list. A collapsible one starts closed and opens from its title. */
export function Group({
  title,
  tip,
  collapsible = false,
  children,
}: {
  title: string;
  tip?: { title: string; action: string };
  collapsible?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!collapsible);
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle>
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex min-h-11 items-center gap-1 uppercase"
          >
            {title}
            <Icon name={open ? "chevronUp" : "chevronDown"} size={16} />
          </button>
        ) : (
          title
        )}
      </SectionTitle>
      {tip && (
        <div
          key={tip.title}
          ref={revealTip}
          id="receipt-tip"
          role="status"
          className="relative z-20 rounded-2xl bg-amber-fill px-4 py-3 text-amber-fill-ink shadow-lg"
        >
          <p className="m-0 font-extrabold">{tip.title}</p>
          <p className="mt-1 mb-0 text-sm font-bold">{tip.action}</p>
        </div>
      )}
      {open && (
        <ul className="m-0 flex list-none flex-col rounded-2xl bg-card p-0 [&>li+li]:border-divider [&>li+li]:border-t">
          {children}
        </ul>
      )}
    </div>
  );
}

/** Said on a row the member just taught: Speis links this printed line when the receipt is added. */
function Remembered() {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-1 text-xs font-extrabold text-brand-ink">
      <Icon name="check" size={12} strokeWidth={3} className="pop-in shrink-0" />
      {t("add.receipt.remembered")}
    </span>
  );
}

/**
 * A line without a food: the food Speis suggests, "Wählen" for another one, or "Kein Lebensmittel".
 */
export function NeedsFoodRow({
  row,
  categories,
  choices,
  highlight,
  inactive,
  nonFood,
  onlyPick,
  onPick,
  onQuickPick,
  onNotFood,
}: {
  row: ReceiptRow;
  categories: readonly CategoryInfo[];
  choices: readonly FoodChoice[];
  highlight: boolean;
  inactive: boolean;
  /** The guide asks for "Kein Lebensmittel" on a line, so no food can be picked. */
  nonFood: boolean;
  /** The guide asks for a food. */
  onlyPick: boolean;
  onPick: () => void;
  onQuickPick: (info: CategoryInfo, existing?: FoodChoice) => void;
  onNotFood: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const hint = row.line.kind === "needs_food" ? row.line : null;
  const suggestedCategoryInfo = hint?.suggestedCategory
    ? categories.find((c) => c.key === hint.suggestedCategory)
    : undefined;
  const quickName = (hint?.suggestedName ?? row.name).trim();
  const existing = suggestedCategoryInfo
    ? hintedFood(choices, quickName, suggestedCategoryInfo.key)
    : undefined;
  const quickLabel = hint?.suggestedVariant ? `${quickName} · ${hint.suggestedVariant}` : quickName;
  return (
    <li
      inert={inactive}
      className={`flex flex-col px-3.5 pt-1.5 pb-3 ${highlight ? highlightedRow : ""}`}
    >
      {/* A bigger target for a finger; "Wählen" is the same for the keyboard and
          screen readers, named after the line. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        disabled={nonFood}
        onClick={onPick}
        className="flex min-h-13 min-w-0 items-center gap-3 text-left"
      >
        <span
          className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${highlight && !nonFood ? "bg-amber-fill text-amber-fill-ink" : "border-[1.5px] border-dashed border-line text-ink-3"}`}
        >
          <Icon name="question" size={18} />
        </span>
        <span className="min-w-0 flex-1 break-words font-bold leading-snug">
          {row.name}
          {row.units > 1 && ` ×${row.units}`}
        </span>
      </button>
      {suggestedCategoryInfo && quickName && (
        <button
          type="button"
          onClick={() => onQuickPick(suggestedCategoryInfo, existing)}
          className={`${answer} mt-1 mb-1 px-3 py-1.5 leading-snug ${likeliest}`}
        >
          <Icon name="plus" size={15} className="shrink-0" />
          <span className="min-w-0 break-words">
            {t(existing ? "add.receipt.quickUse" : "add.receipt.quickCreate", {
              name: quickLabel,
              category: name(suggestedCategoryInfo.name),
            })}
          </span>
        </button>
      )}
      <div className="mt-1 flex gap-2">
        <button
          type="button"
          disabled={nonFood}
          aria-label={t("add.receipt.pickFoodLabel", {
            name: row.units > 1 ? `${row.name} ×${row.units}` : row.name,
          })}
          aria-describedby={highlight && !nonFood ? "receipt-tip" : undefined}
          onClick={onPick}
          className={`${answer} flex-1 px-2 whitespace-nowrap ${suggestedCategoryInfo && quickName ? "border-line bg-card text-brand-ink" : likeliest}`}
        >
          <Icon name="search" size={14} className="shrink-0" />
          {t("add.receipt.choose")}
        </button>
        <button
          type="button"
          disabled={onlyPick}
          aria-describedby={nonFood && highlight ? "receipt-tip" : undefined}
          onClick={onNotFood}
          className={`${answer} flex-1 px-2 whitespace-nowrap ${nonFood && highlight ? "border-amber-line bg-amber-fill text-amber-fill-ink" : "border-line bg-card text-ink-2"}`}
        >
          <Icon name="ban" size={14} className="shrink-0" />
          {t(row.manual ? "add.receipt.remove" : "add.receipt.notFood")}
        </button>
      </div>
    </li>
  );
}

/** A line that is no food, which can be taken back. */
export function NotFoodRow({
  row,
  remembered,
  onIsFood,
}: {
  row: ReceiptRow;
  remembered: boolean;
  onIsFood: () => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex min-h-14 items-center gap-2 py-1 pr-1.5 pl-3.5">
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold text-ink-2">{row.name}</span>
        {remembered && <Remembered />}
      </span>
      <button type="button" onClick={onIsFood} className="pressable action-text shrink-0">
        {t("add.receipt.isFood")}
      </button>
    </li>
  );
}

/**
 * A line with a food. A food Speis guessed says so, shows the whole printed line, so the line
 * can tell a wrong guess, and offers "Ändern" to pick another food. Tapping the row opens it.
 */
export function FoodRow({
  name: printed,
  manual = false,
  highlight,
  inactive,
  line,
  remembered,
  onToggle,
  onOpen,
  onPickOther,
}: {
  name: string;
  /** Added by hand, so there is no printed line to show. */
  manual?: boolean;
  line: FoodLine;
  /** The member chose this food or its variety for the line, and adding the receipt saves that. */
  remembered: boolean;
  highlight: boolean;
  inactive: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onPickOther?: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const expiryLine = useExpiryLine();
  const { draft, checked, suggested } = line;
  const variant = normalizeVariant(draft.variant);
  const label = lotName(draft.food, variant);
  const hint = manual ? t("add.receipt.manual") : printedHint(variant, printed);
  const full = hint ? `${label} · ${hint}` : label;
  const text = suggested ? "break-words" : "truncate";
  const description = useId();
  const recent = line.recent;
  const minutes = recent
    ? Math.max(1, Math.floor((Date.now() - Date.parse(recent.at)) / 60000))
    : 0;
  const dimmed = checked || recent ? "" : "opacity-55";
  return (
    <li
      inert={inactive}
      className={`flex min-h-16 items-center gap-1 pr-1.5 ${highlight ? highlightedRow : ""}`}
    >
      <div className="contents" inert={highlight}>
        <Checkbox
          checked={checked}
          describedBy={recent ? description : undefined}
          onChange={onToggle}
          label={full}
          className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-xl has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand"
        />
        <button
          type="button"
          onClick={onOpen}
          className={`flex min-h-14 min-w-0 flex-1 items-center gap-3 py-1.5 text-left ${dimmed}`}
        >
          <Tile
            short={draft.food.short}
            icon={draft.food.icon}
            variant={variant}
            tile={draft.food.tile}
            size="md"
            homemade={draft.food.homemade}
            count={draft.units}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className={`min-w-0 font-bold leading-snug ${text}`}>{label}</span>
              {variantMissing(draft.food, variant) && <VariantMissing />}
            </span>
            {recent && (
              <span
                id={description}
                className="block break-words text-note font-semibold text-ink-2"
              >
                {recent.full
                  ? t("add.receipt.recent", {
                      name: recent.by,
                      when:
                        minutes >= 60
                          ? t("add.receipt.hours", { count: Math.floor(minutes / 60) })
                          : t("add.receipt.minutes", { count: minutes }),
                    })
                  : t("add.receipt.partial", { count: recent.units })}
              </span>
            )}
            {hint && (
              <span className="block break-words text-xs font-semibold text-ink-2">{hint}</span>
            )}
            {remembered && <Remembered />}
            <span className="block truncate text-xs font-semibold text-ink-2">
              {suggested && (
                <span className="mr-1.5 inline-block rounded-full bg-amber-fill px-1.5 text-micro font-extrabold leading-5 text-amber-fill-ink">
                  {t("add.receipt.guess")}
                </span>
              )}
              {[
                lotKind(draft.food, variant),
                ...expiryLine({ ...draft, estimated: !draft.expiryTouched }),
                draft.location.name,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          {!onPickOther && !inactive && !highlight && (
            <Icon name="chevronRight" size={18} className="mr-1 shrink-0 text-ink-3" />
          )}
        </button>
      </div>
      {onPickOther && (
        <button
          aria-describedby={highlight ? "receipt-tip" : undefined}
          type="button"
          onClick={onPickOther}
          aria-label={t("add.receipt.changeLabel", { name: full })}
          className={`pressable inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border-[1.5px] border-brand/35 bg-card px-3 text-sm font-extrabold text-brand-ink ${dimmed}`}
        >
          <Icon name="pencil" size={14} className="shrink-0" />
          {t("add.receipt.change")}
        </button>
      )}
    </li>
  );
}
