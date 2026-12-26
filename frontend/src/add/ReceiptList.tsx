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
  type Incomplete,
  type Location,
  predictionAt,
  type ScanResult,
  UNEXPLAINED,
} from "../ui/model";
import { type CloseOverlay, useOverlay } from "../ui/overlay";
import { PrimaryButton, Segmented, useLanguage, useLotName } from "../ui/parts";
import { SetDateSheet } from "../ui/SetDateSheet";
import { Sheet } from "../ui/Sheet";
import { DraftForm } from "./DraftForm";
import { openingQuery } from "./lineSearch";
import { NewProduct } from "./NewProduct";
import { ReceiptBarcode } from "./ReceiptBarcode";
import {
  AddAnywaySheet,
  AddMissingPanel,
  AddMissingRow,
  MissingBar,
  SumCard,
} from "./ReceiptIncomplete";
import { PhotoButton, ReceiptPhotoView } from "./ReceiptPhotoView";
import {
  type FoodLine,
  FoodRow,
  Group,
  LineDetail,
  NeedsFoodRow,
  NotFoodRow,
  type RowActions,
  useEuro,
} from "./ReceiptRows";
import { ReceiptSteps } from "./ReceiptSteps";
import {
  canScanPackage,
  type FoodPick,
  linksToSave,
  type ReceiptEvent,
  type ReceiptReview,
  type ReceiptRow,
  teaches,
  unitsToAdd,
} from "./receipt";
import { receiptSums } from "./receiptSums";
import { isFrozenProductName } from "./unpack";
import { useSwipe } from "./useSwipe";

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
  onPick: (choice: FoodPick) => void;
  onClose: () => void;
};
export type GuideStep = { index: number; title: string; action: string } & (
  | { kind: "exclude" }
  | { kind: "pick"; foodId: string; prompt?: string; tapHere: string; retry: string }
  | { kind: "create"; render: (props: GuidePickerProps) => ReactNode }
);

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
  incomplete,
  totalCents,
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
  incomplete: Incomplete | null;
  totalCents?: number | null;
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
    /** Null for an item added by hand, which is no line yet. */
    index: number | null;
    name: string;
    category?: Category | null;
    variant?: string | null;
  } | null>(null);

  const [view, setView] = useState<"list" | "photo">("list");
  const [marked, setMarked] = useState<number | null>(null);
  const [addingMissing, setAddingMissing] = useState(false);
  const money = useEuro();
  const sums = incomplete && receiptSums(rows, incomplete);
  const unread = sums?.missing ?? null;
  const photos = incomplete?.photos ?? null;
  const showsPhoto = photos !== null && view === "photo";
  const swipe = useSwipe((direction) => {
    if (photos) setView(direction === "left" ? "photo" : "list");
  });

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
  // Everything was added before, so nothing is left to add without the missing items.
  const asks = needsFood.length > 0 || (unread !== null && !done);
  const selected = addingMissing ? null : marked;
  const selectedRow = selected === null ? undefined : rows[selected];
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
  const create = (index: number | null, product: FoodPick) => {
    onChange(
      index === null ? { type: "add_manual", ...product } : { type: "pick", index, ...product },
    );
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

  const actions = (index: number): RowActions => ({
    toggle: () => onChange({ type: "toggle", index }),
    edit: () => setEditing(index),
    pickFood: () => openPicker(index),
    notFood: () => onChange({ type: "not_food", index }),
    isFood: () => onChange({ type: "is_food", index }),
  });

  const renderFood = ({ row, line, index }: FoodPlaced) => (
    <FoodRow
      key={index}
      row={row}
      line={line}
      remembered={teaches(row, links)}
      highlight={target?.index === index}
      inactive={!!correction?.locked || (!!target && target.index !== index)}
      actions={actions(index)}
      offersOther={line.suggested || !!correction || (!finish && !guide)}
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
          <h1 className="form-title max-[374px]:text-lead">{t("add.receipt.title")}</h1>
          <p className="m-0 flex flex-wrap gap-x-2 text-note font-semibold text-ink-2 tabular-nums">
            <span>
              {t("add.receipt.lines", { count: rows.filter((row) => !row.manual).length })}
            </span>
            {!sums && totalCents != null && (
              <span>
                {t("add.receipt.sumTotal")} {money(totalCents)}
              </span>
            )}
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
            className="pressable action-secondary action-compact ml-auto shrink-0 whitespace-nowrap max-[374px]:px-2.5"
          >
            <Icon name="clock" size={16} className="max-[374px]:hidden" />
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

      {photos && !(showsPhoto && addingMissing) && (
        <div inert={covered} className="shrink-0 px-4 pb-3">
          <Segmented
            label={t("add.receipt.viewMode")}
            value={view}
            onChange={setView}
            options={[
              {
                value: "list",
                label: (
                  <>
                    <Icon name="receipt" size={16} />
                    {t("add.receipt.viewList")}
                  </>
                ),
              },
              {
                value: "photo",
                label: (
                  <>
                    <Icon name="image" size={16} />
                    {t("add.receipt.viewPhoto")}
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
      {showsPhoto && (
        <div
          inert={covered}
          {...swipe}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4"
        >
          <ReceiptPhotoView
            householdId={householdId}
            photos={photos}
            rows={rows}
            selected={selected}
            onSelect={addingMissing ? undefined : setMarked}
          />
          {selectedRow && selected !== null && (
            <LineDetail
              row={selectedRow}
              actions={actions(selected)}
              onClose={() => setMarked(null)}
            />
          )}
          {sums && (
            // Hidden and not gone behind the search, which gives focus back to its button here.
            <div hidden={addingMissing} className="shrink-0">
              <MissingBar sums={sums} onAdd={() => setAddingMissing(true)} />
            </div>
          )}
        </div>
      )}

      {/* Hidden and not gone behind the photo, so it stays scrolled where it was. */}
      <div
        inert={covered || addingMissing}
        hidden={showsPhoto}
        {...swipe}
        key={overview ? "overview" : "review"}
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4"
      >
        {overview?.intro}
        {sums && (
          <SumCard
            sums={sums}
            picture={
              photos && (
                <PhotoButton
                  householdId={householdId}
                  photos={photos}
                  onOpen={() => setView("photo")}
                />
              )
            }
          />
        )}
        {needsFood.length > 0 && !guide && (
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
              return (
                <NeedsFoodRow
                  key={index}
                  row={row}
                  categories={categories}
                  choices={choices}
                  highlight={highlight}
                  inactive={!!target && !highlight}
                  nonFood={nonFood}
                  onlyPick={!!step}
                  actions={actions(index)}
                  onQuickPick={(info, existing) => quickPick(index, row, info, existing)}
                />
              );
            })}
          </Group>
        )}

        {(remaining.length > 0 || incomplete?.missing) && (
          <Group title={t("add.receipt.food")} tip={targetIsFood ? target : undefined}>
            {remaining.map(renderFood)}
            {incomplete?.missing && <AddMissingRow onClick={() => setAddingMissing(true)} />}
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
              <NotFoodRow
                key={index}
                row={row}
                remembered={teaches(row, links)}
                actions={actions(index)}
              />
            ))}
          </Group>
        )}
        {explains && <ReceiptSteps rows={rows} onClose={explains.onClose} />}
        {canLater && (
          <p
            id={laterHint}
            className="m-0 flex items-start gap-2 text-note font-semibold leading-snug text-ink-2"
          >
            <Icon name="clock" size={16} className="mt-px shrink-0" />
            <span>{t("add.receipt.laterHint")}</span>
          </p>
        )}
      </div>

      {!target && (
        <div
          inert={covered}
          hidden={addingMissing}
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
              disabled={correction?.disabled || empty}
              onClick={() => (asks ? setConfirming(true) : onAdd())}
            >
              <span className="tabular-nums">
                {done ? t("common.done") : empty ? t("add.receipt.nothingChecked") : ending.label}
              </span>
            </PrimaryButton>
          )}
        </div>
      )}

      {confirming && (
        <AddAnywaySheet
          needsFood={needsFood}
          missing={unread}
          anyway={ending.anyway}
          onAdd={() => {
            setConfirming(false);
            onAdd();
          }}
          onClose={() => setConfirming(false)}
        />
      )}
      {edited && picker === null && creating === null && (
        <Sheet
          title={edited.row.manual ? lotName(edited.line.draft.food, null) : edited.row.name}
          onClose={() => setEditing(null)}
        >
          <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
            <DraftForm
              householdId={householdId}
              draft={edited.line.draft}
              locations={locations}
              hint={edited.row.manual ? t("add.receipt.manual") : edited.row.name}
              onEdit={(edit) => onChange({ ...edit, index: edited.index })}
              onNotThis={() => openPicker(edited.index)}
              onSetDate={() => setDating(true)}
              actions={
                <div className="flex gap-2 max-[20rem]:flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      onChange({ type: "not_food", index: edited.index });
                      setEditing(null);
                    }}
                    className="pressable flex min-h-[58px] shrink-0 items-center justify-center rounded-2xl border-[1.5px] border-line bg-card px-4 text-base font-extrabold whitespace-nowrap text-ink-2 max-[20rem]:w-full max-[20rem]:whitespace-normal max-[360px]:px-2 max-[360px]:text-sm"
                  >
                    {t(edited.row.manual ? "add.receipt.remove" : "add.receipt.notFood")}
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
            hint={
              picked.manual ? t("add.receipt.manual") : t("add.printedLine", { line: picked.name })
            }
            initialQuery={
              lookup?.prompt || picked.manual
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
            {!step && picked.line.kind === "food" && !picked.manual && (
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
      {addingMissing && (
        <AddMissingPanel
          householdId={householdId}
          onPick={(food) => {
            onChange({ type: "add_manual", food });
            setAddingMissing(false);
          }}
          onCreate={(name) => {
            setCreating({ index: null, name });
            setAddingMissing(false);
          }}
          onClose={() => setAddingMissing(false)}
        />
      )}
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
          onPickExisting={(food, variant) => create(creating.index, { food, variant })}
          onAdd={(add) => create(creating.index, add)}
        />
      )}
    </section>
  );
}
