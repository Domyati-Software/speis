import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant } from "../data/apply";
import type { CategoryInfo } from "../data/map";
import { Icon } from "../ui/Icon";
import { formatMoney } from "../ui/impactFormat";
import type { FoodChoice } from "../ui/model";
import {
  Checkbox,
  SectionTitle,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
} from "../ui/parts";
import { useExpiryLine, VariantMissing } from "./DraftForm";
import { hintedFood, printedHint, type ReceiptRow } from "./receipt";
import { linePrice } from "./receiptSums";
import { variantMissing } from "./unpack";

export type FoodLine = Extract<ReceiptRow["line"], { kind: "food" }>;

/** What a member can do with one line, wherever the review shows it. */
export type RowActions = {
  toggle: () => void;
  edit: () => void;
  pickFood: () => void;
  notFood: () => void;
  isFood: () => void;
};

const highlightedRow = "relative z-20 rounded-2xl bg-card ring-2 ring-inset ring-amber-line";
/** One of the answers to a line without a food. They share one size, so each reads as a button,
 * and only the likeliest is green: the suggestion, or "Wählen" without one. */
const answer =
  "pressable inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border-[1.5px] text-sm font-extrabold";
const likeliest = "border-brand/35 bg-brand-soft text-brand-ink";

function printedLine({ name, units }: ReceiptRow): string {
  return units > 1 ? `${name} ×${units}` : name;
}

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
  actions,
  onQuickPick,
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
  actions: RowActions;
  onQuickPick: (info: CategoryInfo, existing?: FoodChoice) => void;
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
        onClick={actions.pickFood}
        className="flex min-h-13 min-w-0 items-center gap-3 text-left max-[15rem]:flex-wrap max-[15rem]:justify-end"
      >
        <span
          className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${highlight && !nonFood ? "bg-amber-fill text-amber-fill-ink" : "border-[1.5px] border-dashed border-line text-ink-3"}`}
        >
          <Icon name="question" size={18} />
        </span>
        <span className="min-w-0 flex-1 break-words font-bold leading-snug max-[15rem]:basis-40">
          {printedLine(row)}
        </span>
        <LinePrice row={row} />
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
      <div className="mt-1 flex gap-2 max-[15rem]:flex-wrap">
        <button
          type="button"
          disabled={nonFood}
          aria-label={t("add.receipt.pickFoodLabel", {
            name: printedLine(row),
          })}
          aria-describedby={highlight && !nonFood ? "receipt-tip" : undefined}
          onClick={actions.pickFood}
          className={`${answer} flex-1 px-2 whitespace-nowrap max-[15rem]:flex-auto max-[15rem]:whitespace-normal ${suggestedCategoryInfo && quickName ? "border-line bg-card text-brand-ink" : likeliest}`}
        >
          <Icon name="search" size={14} className="shrink-0" />
          {t("add.receipt.choose")}
        </button>
        <button
          type="button"
          disabled={onlyPick}
          aria-describedby={nonFood && highlight ? "receipt-tip" : undefined}
          onClick={actions.notFood}
          className={`${answer} flex-1 px-2 whitespace-nowrap max-[15rem]:flex-auto max-[15rem]:whitespace-normal ${nonFood && highlight ? "border-amber-line bg-amber-fill text-amber-fill-ink" : "border-line bg-card text-ink-2"}`}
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
  actions,
}: {
  row: ReceiptRow;
  remembered: boolean;
  actions: RowActions;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex min-h-14 items-center gap-2 py-1 pr-1.5 pl-3.5 max-[15rem]:flex-wrap max-[15rem]:justify-end">
      <span className="min-w-0 flex-1 max-[15rem]:basis-full">
        <span className="block break-words font-semibold text-ink-2">{row.name}</span>
        {remembered && <Remembered />}
      </span>
      <LinePrice row={row} />
      <button type="button" onClick={actions.isFood} className="pressable action-text shrink-0">
        {t("add.receipt.isFood")}
      </button>
    </li>
  );
}

export function useEuro(): (cents: number) => string {
  const language = useLanguage();
  return (cents) => formatMoney(cents, "EUR", language, false);
}

/** The line's price, as printed for all its packs. A line without one leaves it out. */
function LinePrice({ row }: { row: ReceiptRow }) {
  const money = useEuro();
  const cents = linePrice(row);
  if (cents === null) return null;
  return (
    <span className="shrink-0 text-base font-bold leading-snug tabular-nums">{money(cents)}</span>
  );
}

/** The printed line, or that there is none, and null when the food's name already says it. */
function rowHint(row: ReceiptRow, line: FoodLine, manual: string): string | null {
  return row.manual ? manual : printedHint(normalizeVariant(line.draft.variant), row.name);
}

/** A food line's name with its printed line, for a control that acts on it. */
function useFoodLabel(): (row: ReceiptRow, line: FoodLine) => string {
  const { t } = useTranslation();
  const lotName = useLotName();
  return (row, line) => {
    const label = lotName(line.draft.food, normalizeVariant(line.draft.variant));
    const hint = rowHint(row, line, t("add.receipt.manual"));
    return hint ? `${label} · ${hint}` : label;
  };
}

/** The food of a line: its picture, its name, whether Speis guessed it, the printed line, and when
 * and where it goes. */
function FoodSummary({
  row,
  line,
  remembered = false,
  recentId,
}: {
  row: ReceiptRow;
  line: FoodLine;
  /** The member chose this food or its variety for the line, and adding the receipt saves that. */
  remembered?: boolean;
  /** Names the note about what was added before, for the line's checkbox. */
  recentId?: string;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const expiryLine = useExpiryLine();
  const { draft, suggested, recent } = line;
  const variant = normalizeVariant(draft.variant);
  const kind = lotKind(draft.food, variant);
  const hint = rowHint(row, line, t("add.receipt.manual")) ?? (kind === null ? row.name : null);
  // The printed line below already says a variety that starts it, except when that is the name.
  const repeated = kind === null && !row.manual && variant && row.name.startsWith(variant);
  const [expiry] = expiryLine({ ...draft, estimated: !draft.expiryTouched });
  const minutes = recent
    ? Math.max(1, Math.floor((Date.now() - Date.parse(recent.at)) / 60000))
    : 0;
  return (
    <>
      <Tile
        short={draft.food.short}
        icon={draft.food.icon}
        variant={variant}
        tile={draft.food.tile}
        size="md"
        homemade={draft.food.homemade}
        count={draft.units}
      />
      <span className="min-w-0 flex-1 text-xs font-semibold text-ink-2">
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span className="min-w-0 break-words text-base font-bold leading-snug text-ink">
            {lotName(draft.food, repeated ? null : variant)}
          </span>
          {suggested && (
            <span className="rounded-full bg-amber-fill px-1.5 text-micro font-extrabold leading-5 text-amber-fill-ink">
              {t("add.receipt.guess")}
            </span>
          )}
          {variantMissing(draft.food, variant) && <VariantMissing />}
        </span>
        {hint && <span className="block break-words">{hint}</span>}
        {recent && (
          <span id={recentId} className="block break-words text-note">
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
        {remembered && <Remembered />}
        <span className="block break-words">
          {[kind, expiry, draft.location.name].filter(Boolean).join(" · ")}
        </span>
      </span>
    </>
  );
}

/**
 * A line with a food. A food Speis guessed says so, shows the whole printed line, so the line
 * can tell a wrong guess, and offers "Ändern" to pick another food. Tapping the row opens it.
 */
export function FoodRow({
  row,
  line,
  remembered,
  highlight,
  inactive,
  actions,
  offersOther,
}: {
  row: ReceiptRow;
  line: FoodLine;
  remembered: boolean;
  highlight: boolean;
  inactive: boolean;
  actions: RowActions;
  /** Another food can be picked right here, and not only once the row is open. */
  offersOther: boolean;
}) {
  const { t } = useTranslation();
  const label = useFoodLabel()(row, line);
  const description = useId();
  const { checked, recent } = line;
  const dimmed = checked || recent ? "" : "opacity-55";
  return (
    <li
      inert={inactive}
      className={`isolate flex min-h-16 items-start py-1.5 pr-3.5 max-[15rem]:flex-wrap max-[15rem]:justify-end ${highlight ? highlightedRow : "relative"}`}
    >
      <div className="contents" inert={highlight}>
        <Checkbox
          checked={checked}
          describedBy={recent ? description : undefined}
          onChange={actions.toggle}
          label={label}
          className="relative z-10 flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-xl has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand"
        />
        {/* The button covers the row, so the price opens it too. */}
        <button
          type="button"
          onClick={actions.edit}
          className={`flex min-w-0 flex-1 items-start gap-3 py-1 text-left max-[15rem]:basis-40 max-[15rem]:gap-2 after:absolute after:inset-0 after:rounded-2xl ${dimmed}`}
        >
          <FoodSummary row={row} line={line} remembered={remembered} recentId={description} />
        </button>
      </div>
      <div
        className={`flex shrink-0 flex-col items-end self-stretch pt-1 pl-2 max-[15rem]:flex-row max-[15rem]:items-center max-[15rem]:gap-3 ${dimmed}`}
      >
        <LinePrice row={row} />
        {offersOther ? (
          <button
            aria-describedby={highlight ? "receipt-tip" : undefined}
            type="button"
            onClick={actions.pickFood}
            aria-label={t("add.receipt.changeLabel", { name: label })}
            className="pressable relative z-10 mt-auto -mr-2 -mb-1 inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm font-extrabold text-brand-ink"
          >
            <Icon name="pencil" size={14} className="shrink-0" />
            {t("add.receipt.change")}
          </button>
        ) : (
          !inactive &&
          !highlight && (
            <Icon name="chevronRight" size={18} className="my-auto shrink-0 text-ink-3" />
          )
        )}
      </div>
    </li>
  );
}

/** What the tapped line became, and the answers to it, joined to the lower edge of the photo. */
export function LineDetail({
  row,
  actions,
  onClose,
}: {
  row: ReceiptRow;
  actions: RowActions;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const foodLabel = useFoodLabel();
  const { line } = row;
  const label = line.kind === "food" ? foodLabel(row, line) : row.name;
  // Three answers fit one row of a phone, without their icons on a small one. Where even that is
  // too wide, they wrap.
  const answerSize = "pressable action-inline grow gap-1 whitespace-nowrap px-1.5 text-note";
  const answerIcon = "shrink-0 max-[389px]:hidden";
  return (
    <section
      aria-label={row.name}
      className="shrink-0 rounded-b-2xl border border-line border-t-0 bg-card px-3 pt-1.5 pb-3"
    >
      <div className="-mx-1 flex items-start max-[15rem]:flex-wrap max-[15rem]:justify-end">
        {line.kind === "food" ? (
          <>
            <Checkbox
              checked={line.checked}
              onChange={actions.toggle}
              label={label}
              className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand"
            />
            <div
              className={`flex min-w-0 flex-1 items-start gap-3 py-1 pl-1 max-[15rem]:basis-40 max-[15rem]:gap-2 ${line.checked ? "" : "opacity-55"}`}
            >
              <FoodSummary row={row} line={line} />
            </div>
          </>
        ) : (
          <div className="min-w-0 flex-1 py-1 pl-1 max-[15rem]:basis-40">
            <p className="m-0 break-words font-bold leading-snug">{printedLine(row)}</p>
            <p className="m-0 text-xs font-semibold text-ink-2">
              {t(line.kind === "needs_food" ? "add.receipt.needsFood" : "add.receipt.notFood")}
            </p>
          </div>
        )}
        <div className="flex shrink-0 flex-col-reverse items-end pl-2 min-[360px]:flex-row min-[360px]:items-start">
          <span className="pt-1 pr-1 min-[360px]:pr-0">
            <LinePrice row={row} />
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="pressable icon-button -mt-1.5 -mr-1"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {line.kind === "food" && (
          <button type="button" onClick={actions.edit} className={`action-secondary ${answerSize}`}>
            <Icon name="pencil" size={15} className={answerIcon} />
            {t("add.receipt.editItem")}
          </button>
        )}
        {line.kind === "not_food" ? (
          <button
            type="button"
            onClick={actions.isFood}
            className={`action-secondary ${answerSize}`}
          >
            <Icon name="plus" size={15} className={answerIcon} />
            {t("add.receipt.isFood")}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={actions.pickFood}
              aria-label={
                line.kind === "food" ? t("add.receipt.changeLabel", { name: label }) : undefined
              }
              className={`${line.kind === "food" ? "action-outline" : "action-secondary"} ${answerSize}`}
            >
              <Icon name="search" size={15} className={answerIcon} />
              {t(line.kind === "food" ? "add.receipt.change" : "add.receipt.pickFood")}
            </button>
            <button
              type="button"
              onClick={actions.notFood}
              data-tone="quiet"
              className={`action-outline ${answerSize}`}
            >
              {t("add.receipt.notFood")}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
