import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VariantField } from "../add/DraftForm";
import { useVariantChips } from "../add/variants";
import { normalizeVariant } from "../data/apply";
import { setVariantCommand } from "../data/commands";
import { useFoodMap } from "../data/queries";
import { BottomSheet } from "./BottomSheet";
import type { Names, StockItem } from "./model";
import { PrimaryButton, useLotName, useName } from "./parts";
import { useUndoable } from "./toast";

const NO_VARIANTS: readonly string[] = [];

/** "Sorte ändern": gives a lot another variety, or none. A lot of that variety takes it in. */
export function VariantSheet({
  householdId,
  item,
  onClose,
}: {
  householdId: string;
  item: StockItem;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const undoable = useUndoable(householdId);
  return (
    <VariantForm
      householdId={householdId}
      foodId={item.foodId}
      names={item.names}
      current={item.variant}
      onSave={(variant) => {
        onClose();
        undoable(
          setVariantCommand(item, variant),
          t("variant.changed", { name: lotName(item, variant) }),
        );
      }}
      onClose={onClose}
    />
  );
}

/** The sheet that asks which variety something is, and hands the tidied answer to `onSave`. */
export function VariantForm({
  householdId,
  foodId,
  names,
  current,
  onSave,
  onClose,
}: {
  householdId: string;
  foodId: string;
  names: Names;
  current: string | null;
  onSave: (variant: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const suggested = useFoodMap(householdId)?.get(foodId)?.variants ?? NO_VARIANTS;
  const chips = useVariantChips(householdId, foodId, suggested);
  const [text, setText] = useState(current ?? "");
  const variant = normalizeVariant(text);
  const title = t("variant.title", { name: name(names) });

  return (
    <BottomSheet label={title} onClose={onClose}>
      <form
        className="flex flex-col gap-[13px] overflow-y-auto"
        onSubmit={(event) => {
          event.preventDefault();
          if (variant !== current) onSave(variant);
        }}
      >
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">{title}</h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {t("variant.now", { variant: current ?? t("variant.none") })}
          </p>
        </div>
        <VariantField value={text} chips={chips} onChange={setText} />
        <PrimaryButton type="submit" icon="check" disabled={variant === current}>
          {t("variant.save")}
        </PrimaryButton>
        <button
          type="button"
          onClick={onClose}
          className="-mt-1 -mb-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </form>
    </BottomSheet>
  );
}
