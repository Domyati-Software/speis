import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeVariant, VARIANT_LENGTH } from "../data/apply";
import { useCategoryName } from "../data/queries";
import { Icon } from "../ui/Icon";
import {
  type DateKind,
  daysBetween,
  durationLabel,
  estimateReason,
  formatDate,
  type IsoDate,
  isApproximate,
  type Location,
  predictionAt,
  shelfLifeLabel,
} from "../ui/model";
import { Choice, SectionLabel, Segmented, Tile, useLanguage, useName, useToday } from "../ui/parts";
import { Stepper } from "../ui/Stepper";
import { type Draft, type DraftEdit, storageQuestion, variantMissing } from "./unpack";
import { useVariantChips, type VariantChip } from "./variants";

/** "~ 7 days · use by" for an estimate, "Fri 11 Dec" for a typed date. */
export function useExpiryLine() {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  return (item: { expiresOn: IsoDate | null; dateKind: DateKind; estimated: boolean }) => {
    const parts: string[] = [];
    if (item.expiresOn) {
      parts.push(
        item.estimated
          ? `~ ${durationLabel(Math.max(0, daysBetween(today, item.expiresOn)), t)}`
          : formatDate(item.expiresOn, language, "short"),
      );
      if (item.dateKind === "use_by") parts.push(t("expiry.useBy").toLowerCase());
    }
    return parts;
  };
}

function EstimateCard({
  draft,
  category,
  onSetDate,
}: {
  draft: Draft;
  category: string;
  onSetDate: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const kind = t(draft.dateKind === "use_by" ? "expiry.useBy" : "expiry.bestBefore").toLowerCase();
  const estimate = draft.expiryTouched ? null : predictionAt(draft.food, draft.location);
  const days = draft.expiresOn ? Math.max(0, daysBetween(today, draft.expiresOn)) : null;

  return (
    <div className="shrink-0 overflow-hidden surface-group">
      <div className="flex items-center gap-3 p-3.5 max-[15rem]:flex-wrap">
        <span className="min-w-0 flex-1 max-[15rem]:basis-full">
          <span className="block text-title font-extrabold leading-tight">
            {days === null ? t("flows.add.noEstimate") : shelfLifeLabel(days, estimate, t)}
          </span>
          <span className="mt-0.5 block text-note font-semibold text-ink-2">
            {days === null
              ? t("flows.add.noEstimateLine")
              : estimate
                ? t(`flows.add.estimateLine.${estimate.source}`, {
                    reason: estimateReason(estimate, category, t),
                    kind,
                  })
                : t("flows.add.exactLine", { kind })}
          </span>
        </span>
        {draft.expiresOn && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold ${draft.dateKind === "use_by" ? "border-danger-ink text-danger-ink" : "border-green-line text-brand-ink"}`}
          >
            {isApproximate(estimate) ? "~ " : ""}
            {formatDate(draft.expiresOn, language, "short")}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onSetDate}
        className="pressable flex min-h-11 w-full items-center gap-2 border-divider border-t px-3.5 py-2 text-left text-sm font-extrabold text-brand-ink max-[15rem]:flex-wrap max-[15rem]:justify-end"
      >
        <Icon name="calendar" size={18} />
        <span className="min-w-0 flex-1 leading-snug max-[15rem]:basis-40">
          {t(`flows.setDate.setPackageDate.${draft.dateKind}`)}
        </span>
        <span className="shrink-0 whitespace-nowrap font-semibold text-ink-2">
          {t("flows.setDate.optional")}
        </span>
        <Icon name="chevronRight" size={16} className="text-ink-2" />
      </button>
    </div>
  );
}

/** "Brokkoli · Kühlschrank oder Gefrierfach?" for an estimate that only makes sense frozen. */
function StorageQuestion({
  draft,
  foodName,
  locations,
  onEdit,
}: {
  draft: Draft;
  foodName: string;
  locations: readonly Location[];
  onEdit: (edit: DraftEdit) => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const question = storageQuestion(draft, locations, today);
  if (!question) return null;
  const { fridge, freezer } = question;
  return (
    <fieldset className="m-0 flex min-w-0 shrink-0 flex-col gap-2 rounded-2xl border-[1.5px] border-amber-line bg-card p-3.5">
      <legend className="float-left max-w-full text-base font-extrabold">
        {t("flows.add.storageQuestion", {
          food: foodName,
          fridge: fridge.name,
          freezer: freezer.name,
        })}
      </legend>
      <div className="clear-both grid grid-cols-2 gap-2 max-[15rem]:grid-cols-1">
        {[fridge, freezer].map((location) => (
          <button
            key={location.id}
            type="button"
            onClick={() => onEdit({ type: "set_location", location })}
            className="pressable min-h-11 min-w-0 rounded-xl bg-chip px-3 text-sm font-extrabold text-ink [overflow-wrap:anywhere]"
          >
            {location.name}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** "Sorte fehlt": a food whose variety tells its lots apart has none yet. */
export function VariantMissing() {
  const { t } = useTranslation();
  return <MissingBadge>{t("variant.missing")}</MissingBadge>;
}

/** Marks something the person still has to fill in. */
export function MissingBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-amber-fill px-2 py-0.5 text-xs font-extrabold text-amber-fill-ink">
      {children}
    </span>
  );
}

/**
 * The optional variety, such as "Schoko": typed, or picked from the household's varieties and
 * the catalog's suggestions. Tapping the chosen chip again clears it. `missing` marks a food
 * whose variety is what tells its lots apart, such as spices, while it has none.
 */
export function VariantField({
  value,
  chips,
  missing = false,
  showOptional = false,
  onChange,
}: {
  value: string;
  chips: readonly VariantChip[];
  missing?: boolean;
  showOptional?: boolean;
  onChange: (variant: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const chosen = normalizeVariant(value);
  // A typed prefix can match a suggestion in another language. Never translate mid-keystroke.
  const [typing, setTyping] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center justify-between gap-2">
        <SectionLabel htmlFor={id}>{t("variant.label")}</SectionLabel>
        {missing ? (
          <VariantMissing />
        ) : (
          showOptional && (
            <span className="mx-1 shrink-0 text-xs font-semibold text-ink-2">
              {t("flows.setDate.optional")}
            </span>
          )
        )}
      </span>
      {chips.length > 0 && (
        <fieldset
          aria-label={t("variant.chips")}
          className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
        >
          {chips.map(({ value: chip, label }) => (
            <Choice
              key={chip}
              on={chip === chosen}
              onClick={() => {
                setTyping(false);
                onChange(chip === chosen ? "" : chip);
              }}
            >
              {label}
            </Choice>
          ))}
        </fieldset>
      )}
      <input
        id={id}
        type="text"
        value={typing ? value : (chips.find((chip) => chip.value === value)?.label ?? value)}
        maxLength={VARIANT_LENGTH}
        autoComplete="off"
        enterKeyHint="done"
        placeholder={t(missing ? "variant.ask" : "variant.placeholder")}
        onChange={(event) => {
          setTyping(true);
          onChange(event.target.value);
        }}
        className="h-11 w-full rounded-xl border-[1.5px] border-line bg-card px-3 text-base font-bold text-ink outline-none placeholder:font-semibold placeholder:text-ink-3 focus:border-focus"
      />
    </div>
  );
}

/** The form for one item, from a scan or a receipt line. `actions` is its bottom bar. */
export function DraftForm({
  householdId,
  draft,
  locations,
  hint,
  onList = false,
  bump = 0,
  onEdit,
  onNotThis,
  onSetDate,
  actions,
}: {
  householdId: string;
  draft: Draft;
  locations: readonly Location[];
  /** What the item was read as, when not a product name: a receipt line, shown whole, with
   * "Lebensmittel ändern" in place of "Nicht das?". */
  hint?: string;
  onList?: boolean;
  bump?: number;
  onEdit: (edit: DraftEdit) => void;
  onNotThis: () => void;
  onSetDate: () => void;
  actions: ReactNode;
}) {
  const { t } = useTranslation();
  const name = useName();
  const language = useLanguage();
  const foodName = name(draft.food.names);
  const category = useCategoryName(householdId)(draft.food.category);
  const chips = useVariantChips(householdId, draft.food.id, draft.food);
  const meta = [draft.productName ?? hint ?? category];
  if (onList) meta.push(t("flows.add.onYourList"));

  return (
    <>
      <div className="-mx-4 flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-4 pb-1">
        <div className="flex items-center gap-2.5 rounded-3xl bg-panel p-3 max-[375px]:flex-wrap max-[15rem]:flex-wrap">
          <Tile
            short={draft.food.short}
            icon={draft.food.icon}
            variant={draft.variant}
            tile={draft.food.tile}
            size="xl"
            homemade={draft.food.homemade}
            count={draft.units}
            bump={bump}
          />
          <span
            className={`min-w-0 flex-1 max-[15rem]:basis-40 ${hint ? "max-[375px]:basis-40" : ""}`}
          >
            <span className="form-title block hyphens-auto">{foodName}</span>
            <span
              className={`block text-note font-semibold text-ink-2 ${hint ? "break-words" : "truncate"}`}
            >
              {meta.join(" · ")}
            </span>
            {hint ? (
              <button
                type="button"
                onClick={onNotThis}
                className="pressable action-outline action-inline mt-1.5"
              >
                <Icon name="pencil" size={14} className="shrink-0" />
                {t("add.receipt.changeFood")}
              </button>
            ) : (
              <button type="button" onClick={onNotThis} className="pressable action-text -ml-1">
                {t("add.notThis")}
              </button>
            )}
          </span>
          <fieldset
            aria-label={t("add.units")}
            className="m-0 flex shrink-0 items-center rounded-full border-0 bg-card p-0.5 max-[375px]:ml-auto max-[15rem]:ml-auto"
          >
            <button
              type="button"
              aria-label={t("add.fewer")}
              disabled={draft.units <= 1}
              onClick={() => onEdit({ type: "set_units", units: draft.units - 1 })}
              className="flex size-11 items-center justify-center rounded-full text-ink-3 disabled:opacity-40"
            >
              <Icon name="minus" size={18} />
            </button>
            <output className="w-5 text-center text-base font-extrabold" aria-live="polite">
              {draft.units}
            </output>
            <button
              type="button"
              aria-label={t("add.more")}
              onClick={() => onEdit({ type: "set_units", units: draft.units + 1 })}
              className="flex size-11 items-center justify-center rounded-full text-ink-3"
            >
              <Icon name="plus" size={18} />
            </button>
          </fieldset>
        </div>

        <VariantField
          value={draft.variant}
          chips={chips}
          missing={variantMissing(draft.food, draft.variant)}
          onChange={(variant) => onEdit({ type: "set_variant", variant })}
        />
        {draft.packSize !== null && (
          <div className="flex shrink-0 items-center justify-between gap-3 surface-group px-3.5 py-1.5 max-[15rem]:flex-wrap">
            <span className="text-base font-extrabold">{t("add.perPack")}</span>
            <Stepper
              value={draft.packSize}
              onChange={(packSize) => onEdit({ type: "set_pack_size", packSize })}
              fewer={t("detail.packFewer")}
              more={t("detail.packMore")}
              editable
            />
          </div>
        )}

        <StorageQuestion draft={draft} foodName={foodName} locations={locations} onEdit={onEdit} />
        <EstimateCard draft={draft} category={category} onSetDate={onSetDate} />

        <div>
          <div className="mb-1.5 section-label">{t("add.where")}</div>
          <Segmented
            label={t("add.where")}
            size="lg"
            wrap
            value={draft.location.id}
            onChange={(id) => {
              const location = locations.find((l) => l.id === id);
              if (location) onEdit({ type: "set_location", location });
            }}
            options={locations.map((l) => ({ value: l.id, label: l.name }))}
          />
        </div>
      </div>
      <div className="shrink-0 bg-canvas">{actions}</div>
      <span className="sr-only" aria-live="polite">
        {draft.expiresOn ? formatDate(draft.expiresOn, language, "short") : ""}
      </span>
    </>
  );
}
