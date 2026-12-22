import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant } from "../data/apply";
import {
  type CreateCategoryCommand,
  createCategoryCommand,
  createFoodCommand,
  type FoodCreation,
  normalizeCategoryName,
} from "../data/commands";
import { defaultCustomFoodIcon, pendingCategory, toPendingFood } from "../data/map";
import { useCategories, useFoods } from "../data/queries";
import { EditableFoodTile } from "../ui/FoodIconPicker";
import type { FoodIconName } from "../ui/foodIcons.gen";
import { Icon } from "../ui/Icon";
import {
  addDays,
  type Category,
  type FoodChoice,
  kindDays,
  type Location,
  namedExactly,
  searchFoods,
  shortNames,
  UNEXPLAINED,
} from "../ui/model";
import {
  PrimaryButton,
  SectionLabel,
  Segmented,
  Tile,
  useLanguage,
  useName,
  useToday,
} from "../ui/parts";
import { type DateChoice, SetDateSheet } from "../ui/SetDateSheet";
import { AddPage } from "./AddPage";
import { CategoryField } from "./CategoryField";
import { CategoryPickerSheet, suggestCategories } from "./CategoryPicker";
import { MissingBadge, VariantField } from "./DraftForm";
import { NewProductEstimate } from "./NewProductEstimate";

export type NewProductAdd = FoodCreation & {
  variant?: string | null;
  food: FoodChoice;
  location: Location;
  expiry: DateChoice | null;
};

/** Foods the household may have meant. Folded away once a category says it is a new one. */
function SimilarFoods({
  foods,
  open,
  onPick,
}: {
  foods: readonly FoodChoice[];
  open: boolean;
  onPick: (food: FoodChoice) => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  if (foods.length === 0) return null;
  return (
    <details open={open} aria-label={t("flows.manual.isItOneOf")} className="group">
      <summary className="pressable flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-1 text-[13px] font-semibold text-ink-2 [&::-webkit-details-marker]:hidden">
        {t("flows.manual.isItOneOf")}
        <Icon name="chevronDown" size={16} className="ml-auto group-open:rotate-180" />
      </summary>
      <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
        {foods.map((food) => (
          <li key={food.id} className="border-divider border-t first:border-t-0">
            <button
              type="button"
              onClick={() => onPick(food)}
              className="pressable hover-row flex min-h-13 w-full items-center gap-3 px-3 py-2 text-left text-[15px] font-bold leading-tight text-ink"
            >
              <Tile short={food.short} icon={food.icon} tile={food.tile} size="sm" />
              <span className="min-w-0 flex-1 break-words">{name(food.names)}</span>
              <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * "New product": names a barcode nobody has scanned, or a food typed in search, once. The
 * category gives the estimate and the date kind; a typed date is optional.
 */
export function NewProduct({
  householdId,
  barcode,
  initialName,
  initialCategory = null,
  receiptVariant,
  locations,
  backLabel,
  submitLabel,
  showDate = true,
  pendingCategories = [],
  onBack,
  onPickExisting,
  onAdd,
}: {
  householdId: string;
  barcode: string | null;
  initialName: string;
  initialCategory?: Category | null;
  /** A receipt shows the variety field even when the line has no suggestion. */
  receiptVariant?: string | null;
  locations: readonly Location[];
  /** Where Back leads, when not to the scanner. */
  backLabel?: string;
  submitLabel: string;
  /** Whether a lot date can be set here (false when only creating a food to link/use). */
  showDate?: boolean;
  pendingCategories?: readonly CreateCategoryCommand[];
  onBack: () => void;
  onPickExisting: (food: FoodChoice, variant?: string | null) => void;
  onAdd: (add: NewProductAdd) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const foods = useFoods(householdId).data ?? [];
  const catalogCategories = useCategories(householdId);
  const [draftCategories, setDraftCategories] =
    useState<readonly CreateCategoryCommand[]>(pendingCategories);
  const allCategories = [...(catalogCategories ?? []), ...draftCategories.map(pendingCategory)];
  const categories = allCategories.filter((c) => c.key !== "leftovers");
  const [editedVariant, setVariant] = useState<string>();
  const variant = editedVariant ?? receiptVariant ?? "";
  // Only an untouched empty field lets the receipt infer a variety from the printed line.
  const selectedVariant =
    editedVariant === undefined && !variant ? undefined : normalizeVariant(variant);
  const [text, setText] = useState(initialName);
  const [category, setCategory] = useState<Category | null>(initialCategory ?? null);
  const [customIcon, setCustomIcon] = useState<FoodIconName | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<DateChoice | null>(null);
  const [dating, setDating] = useState(false);
  const [pickingCategory, setPickingCategory] = useState(false);

  const leftovers = allCategories.find((c) => c.key === "leftovers");
  const trimmedName = text.trim();
  const nameMissing = trimmedName.length === 0;
  const tooLong = Array.from(trimmedName).length > 60;
  const info = categories.find((c) => c.key === category);
  const selectedCategory = info ? category : null;
  const defaultIcon = defaultCustomFoodIcon(selectedCategory, info?.icon);
  const resolvedIcon = customIcon ?? defaultIcon;
  const previewShort = shortNames(trimmedName || "?");
  const previewTile = info?.tile ?? "grey";
  const location =
    locations.find((l) => l.id === locationId) ??
    locations.find((l) => l.kind === info?.location_kind) ??
    locations[0];
  const days = info && location ? kindDays(info.shelf_life_days, location.kind) : null;
  const dateKind = expiry?.dateKind ?? info?.date_kind ?? "best_before";
  const similarFoods =
    trimmedName.length >= 2 ? searchFoods(foods, trimmedName, language).slice(0, 4) : [];
  const suggestedCategories = info ? [] : suggestCategories(trimmedName, categories, similarFoods);
  /** What the main button does next. */
  const step = nameMissing ? "name" : tooLong ? "shorten" : info ? "submit" : "category";
  const nameInput = useRef<HTMLInputElement>(null);
  const categoryButton = useRef<HTMLButtonElement>(null);

  const openCategories = () => {
    // The sheet hands focus back to the field, not to the name, which would bring the keyboard up.
    categoryButton.current?.focus();
    setPickingCategory(true);
  };

  const chooseCategory = (key: Category) => {
    setCategory(key);
    setLocationId(null);
  };

  const saveCategory = (label: string) => {
    const normalized = normalizeCategoryName(label);
    const existing = categories.find((entry) => namedExactly(entry.name, normalized));
    if (existing) {
      chooseCategory(existing.key);
    } else {
      const command = createCategoryCommand(normalized);
      setDraftCategories((prev) => [...prev, command]);
      chooseCategory(command.id);
    }
  };

  const add = () => {
    if (step !== "submit" || !info || !location) return;
    const create = createFoodCommand(text, {
      category: info.key,
      location_kind: location.kind,
      date_kind: dateKind,
      ...(customIcon ? { icon: customIcon } : {}),
    });
    const createCategory = draftCategories.find((command) => command.id === info.key);
    onAdd({
      food: toPendingFood(create, categories),
      ...(selectedVariant !== undefined ? { variant: selectedVariant } : {}),
      create,
      ...(createCategory ? { createCategory } : {}),
      location,
      expiry: showDate ? expiry : null,
    });
  };

  return (
    <AddPage
      title={t("flows.manual.title")}
      backLabel={backLabel ?? t(barcode ? "flows.manual.back" : "common.back")}
      onBack={onBack}
      footer={
        <div className="flex shrink-0 flex-col gap-2 px-4 pt-2 pb-[max(20px,env(safe-area-inset-bottom))]">
          {step === "category" && (
            <p className="m-0 text-center text-[13px] font-semibold text-ink-2">
              {t("flows.manual.nextStep", { action: submitLabel })}
            </p>
          )}
          {step === "submit" ? (
            <PrimaryButton icon="plus" onClick={add} disabled={!location}>
              {submitLabel}
            </PrimaryButton>
          ) : step === "category" ? (
            <PrimaryButton onClick={openCategories} disabled={!catalogCategories}>
              {t("flows.manual.chooseCategory")}
              <Icon name="chevronRight" size={20} />
            </PrimaryButton>
          ) : (
            <PrimaryButton icon="pencil" onClick={() => nameInput.current?.focus()}>
              {t(step === "shorten" ? "flows.manual.shortenName" : "flows.manual.enterName")}
            </PrimaryButton>
          )}
        </div>
      }
    >
      {barcode && (
        <div className="flex items-center gap-2.5 rounded-[14px] bg-track px-3 py-2.5 text-[13px] font-semibold text-ink-3">
          <Icon name="scan" size={20} />
          <span>{t("flows.manual.barcodeNew", { code: barcode })}</span>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="flex items-center justify-between gap-2">
          <SectionLabel htmlFor="new-product-name">{t("flows.manual.name")}</SectionLabel>
          {nameMissing && <MissingBadge>{t("flows.manual.missing")}</MissingBadge>}
        </span>
        <div className="flex items-center gap-2.5">
          <EditableFoodTile
            householdId={householdId}
            short={previewShort}
            icon={resolvedIcon}
            defaultIcon={defaultIcon}
            tile={previewTile}
            size="lg"
            category={selectedCategory}
            onPick={setCustomIcon}
          />
          <input
            ref={nameInput}
            id="new-product-name"
            type="text"
            value={text}
            aria-invalid={tooLong}
            autoComplete="off"
            enterKeyHint={info ? "done" : "next"}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              if (step === "category" && catalogCategories) {
                event.preventDefault();
                openCategories();
              }
            }}
            className={`h-[52px] min-w-0 flex-1 rounded-[14px] border-[1.5px] bg-card px-3.5 text-[17px] font-bold text-ink outline-none transition-colors duration-150 focus:border-brand ${
              tooLong ? "border-danger-ink" : nameMissing ? "border-amber-line" : "border-line"
            }`}
          />
        </div>
        {tooLong && (
          <p role="alert" className="m-0 mx-1 text-[13px] font-semibold text-danger-ink">
            {t("flows.manual.nameTooLong")}
          </p>
        )}
      </div>

      <CategoryField
        ref={categoryButton}
        chosen={info}
        prefilled={info !== undefined && category === initialCategory}
        suggested={suggestedCategories}
        disabled={!catalogCategories}
        onOpen={openCategories}
        onPick={chooseCategory}
      />
      {info && (
        <NewProductEstimate
          days={days}
          dateKind={dateKind}
          expiry={expiry}
          {...(showDate ? { onSetDate: () => setDating(true) } : {})}
        />
      )}
      {info && (
        <div className="flex flex-col gap-1.5">
          <SectionLabel>{t("add.where")}</SectionLabel>
          <Segmented
            label={t("add.where")}
            size="lg"
            wrap
            value={location?.id ?? ""}
            onChange={setLocationId}
            options={locations.map((l) => ({ value: l.id, label: l.name }))}
          />
        </div>
      )}

      {receiptVariant !== undefined && (
        <VariantField value={variant} chips={[]} showOptional onChange={setVariant} />
      )}

      <SimilarFoods
        foods={similarFoods}
        open={!info}
        onPick={(food) => onPickExisting(food, selectedVariant)}
      />

      {pickingCategory && (
        <CategoryPickerSheet
          categories={categories}
          selected={selectedCategory}
          suggested={suggestedCategories}
          reserved={leftovers}
          onPick={(key) => {
            chooseCategory(key);
            setPickingCategory(false);
          }}
          onCreate={(label) => {
            saveCategory(label);
            setPickingCategory(false);
          }}
          onClose={() => setPickingCategory(false)}
        />
      )}
      {dating && (
        <SetDateSheet
          name={trimmedName || t("flows.manual.title")}
          current={{
            expiresOn: expiry?.expiresOn ?? (days === null ? null : addDays(today, days)),
            dateKind,
          }}
          estimate={expiry === null ? UNEXPLAINED : null}
          onSave={(choice) => {
            setExpiry(choice);
            setDating(false);
          }}
          onClose={() => setDating(false)}
        />
      )}
    </AddPage>
  );
}
