import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant } from "../data/apply";
import { createFoodCommand, creationCategories, type FoodCreation } from "../data/commands";
import { type CategoryInfo, pendingCategory, toPendingFood } from "../data/map";
import { useCategories, useFoods } from "../data/queries";
import { FixSearchSheet, NotFoodButton } from "../ui/FixSheet";
import { Icon, type IconName } from "../ui/Icon";
import {
  type Category,
  type FoodChoice,
  type Location,
  type Missing,
  predictionAt,
  type ScanResult,
  UNEXPLAINED,
} from "../ui/model";
import { type CloseOverlay, useOverlay } from "../ui/overlay";
import {
  Checkbox,
  PrimaryButton,
  SectionTitle,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
} from "../ui/parts";
import { SetDateSheet } from "../ui/SetDateSheet";
import { Sheet } from "../ui/Sheet";
import { DraftForm, useExpiryLine, VariantMissing } from "./DraftForm";
import { openingQuery } from "./lineSearch";
import { NewProduct, type NewProductAdd } from "./NewProduct";
import { ReceiptBarcode } from "./ReceiptBarcode";
import { ReceiptSteps } from "./ReceiptSteps";
import {
  canScanPackage,
  hintedFood,
  linksToSave,
  printedHint,
  type ReceiptEvent,
  type ReceiptReview,
  type ReceiptRow,
  teaches,
  unitsToAdd,
} from "./receipt";
import { isFrozenProductName, variantMissing } from "./unpack";

type FoodLine = Extract<ReceiptRow["line"], { kind: "food" }>;
type Placed = { index: number; row: ReceiptRow };
type FoodPlaced = Placed & { line: FoodLine };

/**
 * How the review ends: its button, and the button that goes ahead while a line still needs a food.
 * Without one, the review adds the checked lines to the stock.
 */
export type ReceiptFinish = {
  correction?: { disabled: boolean; locked: boolean; message: string };
  label: string;
  anyway: string;
  icon: IconName;
};

export type GuidePickerProps = {
  onPick: (choice: Omit<Extract<ReceiptEvent, { type: "pick" }>, "type" | "index">) => void;
  onClose: () => void;
};
export type GuideStep = { index: number; title: string; action: string } & (
  | { kind: "exclude" }
  | { kind: "pick"; foodId: string; prompt?: string; tapHere: string; retry: string }
  | { kind: "create"; render: (props: GuidePickerProps) => ReactNode }
);
const highlightedRow = "relative z-20 rounded-2xl bg-card ring-2 ring-inset ring-amber-line";
/** One of the answers to a line without a food. They share one size, so each reads as a button,
 * and only the likeliest is green: the suggestion, or "Wählen" without one. */
const answer =
  "pressable inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border-[1.5px] text-sm font-extrabold";
const likeliest = "border-brand/35 bg-brand-soft text-brand-ink";

/** The rows by section, each with its place in the receipt. */
const NO_LINKS: ReturnType<typeof linksToSave> = new Map();

function sections(rows: readonly ReceiptRow[]) {
  const needsFood: Placed[] = [];
  const foods: FoodPlaced[] = [];
  const notFood: Placed[] = [];
  rows.forEach((row, index) => {
    const { line } = row;
    if (line.kind === "food") foods.push({ index, row, line });
    else (line.kind === "needs_food" ? needsFood : notFood).push({ index, row });
  });
  return { needsFood, foods, notFood };
}

/**
 * A receipt as a list in place of the camera: lines that need a food at the top, the foods to
 * add, and the lines that are not food collapsed at the bottom. Adding while a line still needs a
 * food asks first, since that line is left out.
 */
export function ReceiptList({
  rows,
  linked,
  pendingCreates = [],
  resolveBarcode,
  missing,
  householdId,
  locations,
  onChange,
  onAdd,
  onClose,
  onLater,
  onMove,
  guide,
  steps,
  finish,
}: {
  rows: readonly ReceiptRow[];
  /** What the server already remembers for a text, which is what a row's choice is new against. */
  linked: ReceiptReview["linked"];
  pendingCreates?: readonly FoodCreation[];
  resolveBarcode?: (code: string) => Promise<ScanResult>;
  missing: Missing | null;
  householdId: string;
  locations: readonly Location[];
  onChange: (event: ReceiptEvent) => void;
  onAdd: () => void;
  onClose: CloseOverlay;
  /** Closes a receipt the server keeps waiting, so the member reviews it another time. */
  onLater?: () => void;
  onMove?: { name: string; open: () => void };
  /**
   * Teaches the review in the welcome demo and puts guesses first. It opens with `intro` over the
   * ordinary list. `start` then leads through the lines from `current`, the first one still open;
   * without one, nothing is left to teach and the review ends as usual.
   */
  guide?: {
    intro: ReactNode;
    start: string;
    current: GuideStep | undefined;
    skip: string;
  };
  /**
   * Says what to do on a household's first receipt, while there is something to add or to give a
   * food. The guide does that itself, so its caller passes none.
   */
  steps?: { onClose: () => void };
  finish?: ReceiptFinish;
}) {
  const { t } = useTranslation();
  const name = useName();
  const lotName = useLotName();
  const language = useLanguage();
  const laterHint = useId();
  const canLater = onLater !== undefined && !guide;
  useOverlay(onClose);
  const catalogCategories = useCategories(householdId);
  const categories = [
    ...(catalogCategories ?? []),
    ...creationCategories(pendingCreates).map(pendingCategory),
  ].filter((c) => c.key !== "leftovers");
  const choices = [
    ...(useFoods(householdId).data ?? []),
    ...pendingCreates.map(({ create }) => toPendingFood(create, categories)),
  ];
  const [editing, setEditing] = useState<number | null>(null);
  const [dating, setDating] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [picker, setPicker] = useState<{ index: number; kind: "search" | "scan" } | null>(null);
  const openPicker = (index: number) => setPicker({ index, kind: "search" });
  const [creating, setCreating] = useState<{
    index: number;
    name: string;
    category?: Category | null;
    variant?: string | null;
  } | null>(null);

  const { needsFood, foods, notFood } = sections(rows);
  if (guide) foods.sort((a, b) => Number(b.line.suggested) - Number(a.line.suggested));
  const [guidePhase, setGuidePhase] = useState<"overview" | "active" | "skipped">("overview");
  const overview = guidePhase === "overview" ? guide : undefined;
  const [retry, setRetry] = useState(false);
  const target = guidePhase === "active" ? guide?.current : undefined;
  const nonFood = target?.kind === "exclude";
  const step = nonFood ? undefined : target;
  const lookup = step?.kind === "pick" ? step : undefined;
  const targetIsFood = target && rows[target.index]?.line.kind === "food";
  const count = unitsToAdd(rows);
  const already = foods.filter(({ line }) => line.recent?.full);
  const remaining = foods.filter(({ line }) => !line.recent?.full);
  const done = already.length > 0 && !remaining.length && !needsFood.length && !count;
  const edited = foods.find(({ index }) => index === editing);
  const picked = picker && rows[picker.index];
  const covered = picker !== null || creating !== null || edited !== undefined || confirming;
  const ending: ReceiptFinish = finish ?? {
    label: t("add.receipt.add", { count }),
    anyway: t("add.receipt.addAnyway", { count }),
    icon: "plus",
  };

  const correction = ending.correction;
  const empty = count === 0 && !correction && !done;
  // A review with nothing to add cannot be sent, so no choice in it is saved either.
  const links = empty ? NO_LINKS : linksToSave({ rows, linked });
  const explains = done ? undefined : steps;
  const unavailable = needsFood.some(
    ({ row }) => row.line.kind === "needs_food" && row.line.unavailable,
  );

  const closePicker = () => {
    setRetry(false);
    setPicker(null);
  };
  const pick: GuidePickerProps["onPick"] = (choice) => {
    if (lookup && lookup.foodId !== choice.food.id) {
      setRetry(true);
      return;
    }
    if (picker !== null) onChange({ type: "pick", index: picker.index, ...choice });
    closePicker();
  };

  /** A food named on New product is queued on the receipt and picked for all matching lines. */
  const create = (index: number, product: NewProductAdd) => {
    onChange({ type: "pick", index, ...product });
    setCreating(null);
  };

  /** Creates a custom food in one tap from backend category/name/variant hints. */
  const quickPick = (index: number, row: ReceiptRow, info: CategoryInfo, existing?: FoodChoice) => {
    if (row.line.kind !== "needs_food") return;
    const foodName = (row.line.suggestedName ?? row.name).trim();
    if (existing) {
      onChange({ type: "pick", index, food: existing, variant: row.line.suggestedVariant ?? null });
      return;
    }
    if (!foodName || Array.from(foodName).length > 60) {
      setCreating({
        index,
        name: foodName,
        category: info.key,
        variant: row.line.suggestedVariant ?? null,
      });
      return;
    }
    const location =
      (isFrozenProductName(row.name) ? locations.find((l) => l.kind === "freezer") : undefined) ??
      locations.find((l) => l.kind === info.location_kind) ??
      locations[0];
    const cmd = createFoodCommand(foodName, {
      category: info.key,
      location_kind: location?.kind ?? info.location_kind,
      date_kind: info.date_kind,
    });
    const food = toPendingFood(cmd, categories);
    onChange({
      type: "pick",
      index,
      food,
      create: cmd,
      ...(location ? { location } : {}),
      ...(row.line.suggestedVariant ? { variant: row.line.suggestedVariant } : {}),
    });
  };

  const renderFood = ({ row, line, index }: FoodPlaced) => (
    <FoodRow
      key={index}
      name={row.name}
      line={line}
      remembered={teaches(row, links)}
      highlight={target?.index === index}
      inactive={!!correction?.locked || (!!target && target.index !== index)}
      onToggle={() => onChange({ type: "toggle", index })}
      onOpen={() => setEditing(index)}
      onPickOther={
        line.suggested || correction || (!finish && !guide) ? () => openPicker(index) : undefined
      }
    />
  );

  return (
    <section aria-label={t("add.receipt.title")} className="unpack-page z-50 bg-canvas text-ink">
      {target && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 bg-black/55" />
      )}
      <header
        inert={covered}
        className="flex shrink-0 items-center gap-3 px-4 pt-[max(16px,env(safe-area-inset-top))] pb-3"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t("add.receipt.close")}
          className="pressable nav-button"
        >
          <Icon name="close" size={22} />
        </button>
        <div className="min-w-0">
          <h1 className="form-title">{t("add.receipt.title")}</h1>
          <p className="m-0 text-note font-semibold text-ink-2">
            {t("add.receipt.lines", { count: rows.length })}
          </p>
        </div>
        {target && guide && (
          <button
            type="button"
            className="pressable relative z-20 ml-auto min-h-11 max-w-[48%] shrink-0 text-balance px-1 text-sm font-extrabold leading-tight text-white"
            onClick={() => setGuidePhase("skipped")}
          >
            {guide.skip}
          </button>
        )}
        {canLater && (
          <button
            type="button"
            onClick={onLater}
            aria-describedby={laterHint}
            className="pressable action-secondary action-compact ml-auto shrink-0 whitespace-nowrap"
          >
            <Icon name="clock" size={16} />
            {t("add.receipt.later")}
          </button>
        )}
      </header>
      {onMove && (
        <button
          type="button"
          disabled={covered}
          onClick={onMove.open}
          className="pressable mx-4 mb-2 flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-card px-3 text-sm font-bold"
        >
          <span className="min-w-0 flex-1 truncate text-left">{onMove.name}</span>
          <span className="font-extrabold text-brand-ink">{t("add.waiting.move")}</span>
          <Icon name="chevronRight" size={16} className="text-brand-ink" />
        </button>
      )}

      <div
        inert={covered}
        key={overview ? "overview" : "review"}
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4"
      >
        {canLater && (
          <p
            id={laterHint}
            className="m-0 flex items-start gap-2.5 rounded-2xl bg-brand-soft/75 px-3.5 py-2.5 text-note font-semibold leading-snug text-brand-ink"
          >
            <Icon name="clock" size={16} className="mt-0.5 shrink-0" />
            <span>{t("add.receipt.laterHint")}</span>
          </p>
        )}
        {overview?.intro}
        {missing && (
          <p
            role="status"
            className="m-0 rounded-2xl bg-amber-fill px-3.5 py-3 text-sm font-bold text-amber-fill-ink"
          >
            <MissingNotice missing={missing} />
          </p>
        )}
        {explains && <ReceiptSteps rows={rows} onClose={explains.onClose} />}
        {/* The steps say how to give a line its food, but not that a moved receipt's food is
            missing in this household. */}
        {needsFood.length > 0 && !guide && (unavailable || !explains) && (
          <p className="m-0 text-sm font-semibold text-ink-2">
            {t(unavailable ? "add.receipt.reviewHere" : "add.receipt.open", {
              count: needsFood.length,
            })}
          </p>
        )}
        {needsFood.length > 0 && (
          <Group title={t("add.receipt.needsFood")} tip={targetIsFood ? undefined : target}>
            {needsFood.map(({ row, index }) => {
              const highlight = target?.index === index;
              const hint = row.line.kind === "needs_food" ? row.line : null;
              const suggestedCategoryInfo = hint?.suggestedCategory
                ? categories.find((c) => c.key === hint.suggestedCategory)
                : undefined;
              const quickName = (hint?.suggestedName ?? row.name).trim();
              const existing = suggestedCategoryInfo
                ? hintedFood(choices, quickName, suggestedCategoryInfo.key)
                : undefined;
              const quickLabel = hint?.suggestedVariant
                ? `${quickName} · ${hint.suggestedVariant}`
                : quickName;
              return (
                <li
                  key={index}
                  inert={!!target && !highlight}
                  className={`flex flex-col px-3.5 pt-1.5 pb-3 ${highlight ? highlightedRow : ""}`}
                >
                  {/* A bigger target for a finger; "Wählen" is the same for the keyboard and
                      screen readers, named after the line. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    disabled={nonFood}
                    onClick={() => openPicker(index)}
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
                      onClick={() => quickPick(index, row, suggestedCategoryInfo, existing)}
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
                      onClick={() => openPicker(index)}
                      className={`${answer} flex-1 px-2 whitespace-nowrap ${suggestedCategoryInfo && quickName ? "border-line bg-card text-brand-ink" : likeliest}`}
                    >
                      <Icon name="search" size={14} className="shrink-0" />
                      {t("add.receipt.choose")}
                    </button>
                    <button
                      type="button"
                      disabled={!!step}
                      aria-describedby={nonFood && highlight ? "receipt-tip" : undefined}
                      onClick={() => onChange({ type: "not_food", index })}
                      className={`${answer} flex-1 px-2 whitespace-nowrap ${nonFood && highlight ? "border-amber-line bg-amber-fill text-amber-fill-ink" : "border-line bg-card text-ink-2"}`}
                    >
                      <Icon name="ban" size={14} className="shrink-0" />
                      {t("add.receipt.notFood")}
                    </button>
                  </div>
                </li>
              );
            })}
          </Group>
        )}

        {remaining.length > 0 && (
          <Group title={t("add.receipt.food")} tip={targetIsFood ? target : undefined}>
            {remaining.map(renderFood)}
          </Group>
        )}

        {already.length > 0 && (
          <Group collapsible title={t("add.receipt.already", { count: already.length })}>
            {already.map(renderFood)}
          </Group>
        )}

        {notFood.length > 0 && (
          <Group title={`${t("add.receipt.notFood")} · ${notFood.length}`} collapsible>
            {notFood.map(({ row, index }) => (
              <li key={index} className="flex min-h-14 items-center gap-2 py-1 pr-1.5 pl-3.5">
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-semibold text-ink-2">{row.name}</span>
                  {teaches(row, links) && <Remembered />}
                </span>
                <button
                  type="button"
                  onClick={() => onChange({ type: "is_food", index })}
                  className="pressable action-text shrink-0"
                >
                  {t("add.receipt.isFood")}
                </button>
              </li>
            ))}
          </Group>
        )}
      </div>

      {!target && (
        <div
          inert={covered}
          className="shrink-0 px-4 pt-2 pb-[max(16px,env(safe-area-inset-bottom))]"
        >
          {correction && (
            <p role="status" className="mb-2 text-sm font-bold text-ink-2">
              {correction.message}
            </p>
          )}
          {overview?.current ? (
            <PrimaryButton size="lg" onClick={() => setGuidePhase("active")}>
              {overview.start}
            </PrimaryButton>
          ) : (
            <PrimaryButton
              size="lg"
              icon={ending.icon}
              onClick={() => (needsFood.length > 0 ? setConfirming(true) : onAdd())}
              disabled={correction?.disabled || empty}
            >
              <span className="tabular-nums">
                {done ? t("common.done") : empty ? t("add.receipt.nothingChecked") : ending.label}
              </span>
            </PrimaryButton>
          )}
        </div>
      )}

      {confirming && (
        <Sheet
          title={t("add.receipt.skipTitle", { count: needsFood.length })}
          onClose={() => setConfirming(false)}
          surface="card"
        >
          <p className="m-0 text-sm font-semibold text-ink-2">
            {t("add.receipt.skipBody", { count: needsFood.length })}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 overflow-y-auto pl-5 text-sm font-bold">
            {needsFood.map(({ row, index }) => (
              <li key={index} className="break-words">
                {row.name}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-2 pt-1">
            <PrimaryButton size="lg" onClick={() => setConfirming(false)}>
              {t("add.receipt.back")}
            </PrimaryButton>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                onAdd();
              }}
              className="pressable flex min-h-[58px] items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-ink-2"
            >
              {ending.anyway}
            </button>
          </div>
        </Sheet>
      )}
      {edited && picker === null && creating === null && (
        <Sheet title={edited.row.name} onClose={() => setEditing(null)}>
          <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
            <DraftForm
              householdId={householdId}
              draft={edited.line.draft}
              locations={locations}
              hint={edited.row.name}
              onEdit={(edit) => onChange({ ...edit, index: edited.index })}
              onNotThis={() => openPicker(edited.index)}
              onSetDate={() => setDating(true)}
              actions={
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onChange({ type: "not_food", index: edited.index });
                      setEditing(null);
                    }}
                    className="pressable flex min-h-[58px] shrink-0 items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-ink-2"
                  >
                    {t("add.receipt.notFood")}
                  </button>
                  <PrimaryButton size="lg" icon="check" onClick={() => setEditing(null)}>
                    {t("common.done")}
                  </PrimaryButton>
                </div>
              }
            />
          </div>
        </Sheet>
      )}
      {dating && edited && picker === null && creating === null && (
        <SetDateSheet
          name={lotName(edited.line.draft.food, normalizeVariant(edited.line.draft.variant))}
          current={edited.line.draft}
          estimate={
            edited.line.draft.expiryTouched
              ? null
              : (predictionAt(edited.line.draft.food, edited.line.draft.location) ?? UNEXPLAINED)
          }
          onSave={(choice) => {
            onChange({ type: "set_expiry", index: edited.index, ...choice });
            setDating(false);
          }}
          onClose={() => setDating(false)}
        />
      )}
      {picker?.kind === "scan" && picked && resolveBarcode && (
        <ReceiptBarcode
          key={`${householdId}:${picker.index}`}
          resolve={resolveBarcode}
          line={picked.name}
          onClose={() => openPicker(picker.index)}
          onConfirm={(result) => {
            onChange({ type: "confirm_scan", index: picker.index, result });
            closePicker();
          }}
        />
      )}
      {picker?.kind === "search" &&
        picked &&
        (step?.kind === "create" ? (
          step.render({ onPick: pick, onClose: closePicker })
        ) : (
          <FixSearchSheet
            guide={
              lookup && {
                foodId: lookup.foodId,
                label: lookup.tapHere,
                prompt: lookup.prompt,
                retry: retry ? lookup.retry : undefined,
                clearRetry: () => setRetry(false),
              }
            }
            householdId={householdId}
            title={t(
              picked.line.kind === "food" ? "add.searchTitle.notThis" : "add.searchTitle.unknown",
            )}
            hint={t("add.printedLine", { line: picked.name })}
            initialQuery={
              lookup?.prompt
                ? ""
                : openingQuery(
                    choices,
                    picked.name,
                    language,
                    picked.line.kind === "food" ? picked.line.draft.food.id : undefined,
                  )
            }
            // Only a name the server made of the line adds something before anything is typed. The
            // whole printed line would put a food named like the receipt above the frequent foods.
            newName={
              picked.line.kind === "needs_food"
                ? (picked.line.suggestedName ?? undefined)
                : undefined
            }
            source="receipt"
            onPick={(food) => pick({ food })}
            onCreate={(text) => {
              if (lookup) {
                setRetry(true);
                return;
              }
              const { line } = picked;
              setCreating({
                index: picker.index,
                name: text,
                category: line.kind === "needs_food" ? (line.suggestedCategory ?? null) : null,
                variant: line.kind === "needs_food" ? (line.suggestedVariant ?? null) : null,
              });
              closePicker();
            }}
            onClose={closePicker}
          >
            {resolveBarcode && canScanPackage(picked) && (
              <button
                type="button"
                onClick={() => setPicker({ index: picker.index, kind: "scan" })}
                className="pressable action-secondary action-compact shrink-0"
              >
                <Icon name="scan" size={20} />
                {t("add.receipt.scanPackage")}
              </button>
            )}
            {!step && picked.line.kind === "food" && (
              <NotFoodButton
                onClick={() => {
                  onChange({ type: "not_food", index: picker.index });
                  setPicker(null);
                  setEditing(null);
                }}
              />
            )}
          </FixSearchSheet>
        ))}
      {creating && (
        <NewProduct
          householdId={householdId}
          barcode={null}
          initialName={creating.name}
          receiptVariant={creating.variant ?? null}
          initialCategory={creating.category ?? null}
          pendingCategories={creationCategories(pendingCreates)}
          locations={locations}
          backLabel={t("add.receipt.back")}
          submitLabel={t("add.receipt.useFood")}
          onBack={() => setCreating(null)}
          onPickExisting={(food, variant) => {
            onChange({
              type: "pick",
              index: creating.index,
              food,
              variant,
            });
            setCreating(null);
          }}
          onAdd={(add) => create(creating.index, add)}
        />
      )}
    </section>
  );
}

function revealTip(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "start" });
}

/** One section of the list. A collapsible one starts closed and opens from its title. */
function Group({
  title,
  tip,
  collapsible = false,
  children,
}: {
  title: string;
  tip?: Pick<GuideStep, "title" | "action">;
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
 * A line with a food. A food Speis guessed says so, shows the whole printed line, so the line
 * can tell a wrong guess, and offers "Ändern" to pick another food. Tapping the row opens it.
 */
function FoodRow({
  name: printed,
  highlight,
  inactive,
  line,
  remembered,
  onToggle,
  onOpen,
  onPickOther,
}: {
  name: string;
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
  const hint = printedHint(variant, printed);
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

/** "2 Artikel auf dem Bon wurden nicht gelesen", or the amount the total has over the rows. */
function MissingNotice({ missing }: { missing: Missing }) {
  const { t } = useTranslation();
  const language = useLanguage();
  if (missing.type === "items_missing") return t("add.receipt.unread", { count: missing.count });
  const amount = new Intl.NumberFormat(language, { style: "currency", currency: "EUR" });
  return t("add.receipt.amountMissing", { amount: amount.format(missing.cents / 100) });
}
