import { useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant } from "../data/apply";
import {
  type CreateCategoryCommand,
  createCategoryCommand,
  createFoodCommand,
  type FoodCreation,
  normalizeCategoryName,
} from "../data/commands";
import { pendingCategory, toPendingFood } from "../data/map";
import { useCategories, useFoods } from "../data/queries";
import { FoodIconPickerSheet } from "../ui/FoodIconPicker";
import type { FoodIconName } from "../ui/foodIcons.gen";
import { Icon } from "../ui/Icon";
import {
  addDays,
  type Category,
  durationLabel,
  type FoodChoice,
  formatDate,
  kindDays,
  type Location,
  namedExactly,
  searchFoods,
  shortNames,
  UNEXPLAINED,
} from "../ui/model";
import { NameForm } from "../ui/NameForm";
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
import { AddPage, EstimateBox } from "./AddPage";
import { CategoryPickerSheet } from "./CategoryPicker";
import { VariantField } from "./DraftForm";

export type NewProductAdd = FoodCreation & {
  variant?: string | null;
  food: FoodChoice;
  location: Location;
  expiry: DateChoice | null;
};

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
  const name = useName();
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
  const [pickingIcon, setPickingIcon] = useState(false);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<DateChoice | null>(null);
  const [dating, setDating] = useState(false);
  const [pickingCategory, setPickingCategory] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);

  const leftovers = allCategories.find((c) => c.key === "leftovers");
  const tooLong = Array.from(text.trim()).length > 60;
  const info = categories.find((c) => c.key === category);
  const selectedCategory = info ? category : null;
  const defaultIcon: FoodIconName | null =
    selectedCategory === "spices" ? (info?.icon ?? "mortar-pestle") : null;
  const resolvedIcon = customIcon ?? defaultIcon;
  const previewShort = shortNames(text.trim() || "?");
  const previewTile = info?.tile ?? "grey";
  const location =
    locations.find((l) => l.id === locationId) ??
    locations.find((l) => l.kind === info?.location_kind) ??
    locations[0];
  const days = info && location ? kindDays(info.shelf_life_days, location.kind) : null;
  const dateKind = expiry?.dateKind ?? info?.date_kind ?? "best_before";
  const suggestions = text.trim().length >= 2 ? searchFoods(foods, text, language).slice(0, 4) : [];
  const ready =
    !creatingCategory &&
    !tooLong &&
    text.trim().length > 0 &&
    info !== undefined &&
    location !== undefined;

  const estimate = () => {
    if (expiry) {
      return {
        title: formatDate(expiry.expiresOn, language, "long"),
        badge: formatDate(expiry.expiresOn, language, "short"),
      };
    }
    if (days === null) return { title: t("flows.add.noEstimate"), badge: null };
    const when = `~ ${durationLabel(days, t)}`;
    return {
      title: t(dateKind === "use_by" ? "flows.manual.binIt" : "flows.manual.checkIt", { when }),
      badge: when,
    };
  };
  const box = estimate();

  const chooseCategory = (key: Category | null) => {
    setCategory(key);
    setLocationId(null);
  };

  const saveCategory = async (label: string) => {
    const normalized = normalizeCategoryName(label);
    const existing = categories.find((entry) => namedExactly(entry.name, normalized));
    if (existing) {
      chooseCategory(existing.key);
    } else {
      const command = createCategoryCommand(normalized);
      setDraftCategories((prev) => [...prev, command]);
      chooseCategory(command.id);
    }
    setCreatingCategory(false);
  };

  const add = () => {
    if (!ready || !info || !location) return;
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
        <div className="flex flex-col gap-1 px-4 pb-[max(20px,env(safe-area-inset-bottom))]">
          <PrimaryButton icon="plus" onClick={add} disabled={!ready}>
            {submitLabel}
          </PrimaryButton>
          {showDate && (
            <button
              type="button"
              disabled={!info}
              onClick={() => setDating(true)}
              className="pressable inline-flex min-h-11 items-center gap-1.5 self-center rounded-xl px-2 py-2 text-center text-sm font-extrabold leading-snug text-brand-ink disabled:opacity-45"
            >
              <Icon name="calendar" size={16} />
              {t(`flows.manual.setPackageDateInstead.${dateKind}`)}
            </button>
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
        <SectionLabel htmlFor="new-product-name">{t("flows.manual.name")}</SectionLabel>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setPickingIcon(true)}
            aria-label={t("detail.changeIcon")}
            className="pressable relative shrink-0 rounded-xl"
          >
            <Tile short={previewShort} icon={resolvedIcon} tile={previewTile} size="lg" />
            <span
              aria-hidden="true"
              className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-card text-ink-2 ring-1 ring-line"
            >
              <Icon name="pencil" size={11} />
            </span>
          </button>
          <input
            id="new-product-name"
            type="text"
            value={text}
            aria-invalid={tooLong}
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
            className="h-[52px] min-w-0 flex-1 rounded-[14px] border-[1.5px] border-line bg-card px-3.5 text-[17px] font-bold text-ink outline-none focus:border-brand"
          />
        </div>
        {tooLong && <p role="alert">{t("flows.manual.nameTooLong")}</p>}
        {suggestions.length > 0 && (
          <fieldset
            aria-label={t("flows.manual.isItOneOf")}
            className="m-0 mt-1 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0"
          >
            <span className="mx-1 text-[13px] font-semibold text-ink-2">
              {t("flows.manual.isItOneOf")}
            </span>
            {suggestions.map((food) => (
              <button
                key={food.id}
                type="button"
                onClick={() => onPickExisting(food, selectedVariant)}
                className="pressable inline-flex min-h-9 items-center rounded-full border-[1.5px] border-line border-dashed bg-card px-3 text-sm font-bold text-ink"
              >
                {name(food.names)}
              </button>
            ))}
          </fieldset>
        )}
      </div>
      {receiptVariant !== undefined && (
        <VariantField value={variant} chips={[]} onChange={setVariant} />
      )}
      <div className="flex flex-col gap-1.5">
        <SectionLabel htmlFor="new-product-category">{t("flows.manual.category")}</SectionLabel>
        <button
          id="new-product-category"
          type="button"
          data-category={selectedCategory ?? ""}
          disabled={!catalogCategories}
          onClick={() => setPickingCategory(true)}
          className="pressable flex min-h-[52px] w-full items-center gap-3 rounded-[14px] border-[1.5px] border-line bg-card px-3 py-1.5 text-left text-base font-bold text-ink focus:border-brand disabled:opacity-50"
        >
          {info ? (
            <>
              <Tile
                short={shortNames(name(info.name))}
                icon={info.icon}
                tile={info.tile}
                size="sm"
              />
              <span className="min-w-0 flex-1 truncate">{name(info.name)}</span>
            </>
          ) : (
            <span className="min-w-0 flex-1 truncate text-ink-2">
              {t("flows.manual.chooseCategory")}
            </span>
          )}
          <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
        </button>
        {creatingCategory ? (
          <NameForm
            label={t("flows.manual.categoryName")}
            placeholder={t("flows.manual.categoryName")}
            submitLabel={t("common.save")}
            validate={(label) =>
              leftovers && namedExactly(leftovers.name, label)
                ? t("flows.manual.reservedCategory")
                : undefined
            }
            onSubmit={saveCategory}
            onCancel={() => setCreatingCategory(false)}
          />
        ) : (
          <button
            type="button"
            disabled={!catalogCategories}
            onClick={() => setCreatingCategory(true)}
            className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-xl px-2 text-sm font-extrabold text-brand-ink disabled:opacity-50"
          >
            <Icon name="plus" size={16} />
            {t("flows.manual.addCategory")}
          </button>
        )}
      </div>
      {info && (
        <EstimateBox
          title={box.title}
          body={
            expiry
              ? t("flows.add.exactLine", {
                  kind: t(
                    dateKind === "use_by" ? "expiry.useBy" : "expiry.bestBefore",
                  ).toLowerCase(),
                })
              : days === null
                ? t("flows.add.noEstimateLine")
                : `${t("flows.manual.estimateBody")} ${t(dateKind === "use_by" ? "flows.manual.useByBody" : "flows.manual.bestBeforeBody")}`
          }
          badge={box.badge}
        />
      )}
      <div className="flex flex-col gap-1.5">
        <SectionLabel>{t("add.where")}</SectionLabel>
        <Segmented
          label={t("add.where")}
          size="lg"
          value={location?.id ?? ""}
          onChange={setLocationId}
          options={locations.map((l) => ({ value: l.id, label: l.name }))}
        />
      </div>
      {pickingIcon && (
        <FoodIconPickerSheet
          value={resolvedIcon}
          defaultIcon={defaultIcon}
          short={previewShort}
          tile={previewTile}
          category={selectedCategory}
          categoryIcon={info?.icon}
          foods={foods}
          categories={categories}
          onPick={(next) => {
            setCustomIcon(next);
            setPickingIcon(false);
          }}
          onClose={() => setPickingIcon(false)}
        />
      )}
      {pickingCategory && (
        <CategoryPickerSheet
          categories={categories}
          selected={selectedCategory}
          reserved={leftovers}
          onPick={(key) => {
            chooseCategory(key);
            setPickingCategory(false);
          }}
          onCreate={(label) => {
            void saveCategory(label);
            setPickingCategory(false);
          }}
          onClose={() => setPickingCategory(false)}
        />
      )}
      {dating && (
        <SetDateSheet
          name={text.trim() || t("flows.manual.title")}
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
