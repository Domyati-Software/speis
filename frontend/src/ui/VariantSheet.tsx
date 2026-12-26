import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VariantField } from "../add/DraftForm";
import { useVariantChips } from "../add/variants";
import { normalizeVariant } from "../data/apply";
import { setVariantCommand } from "../data/commands";
import { useFoodMap } from "../data/queries";
import { nameIn } from "./messageName";
import type { Names, StockItem } from "./model";
import { PrimaryButton, useLotName, useName, useVariantLabel } from "./parts";
import { Sheet } from "./Sheet";
import { useUndoable } from "./toast";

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
          t("variant.changed", { name: nameIn(lotName(item, variant)) }),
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
  const variantLabel = useVariantLabel();
  const food = useFoodMap(householdId)?.get(foodId);
  const chips = useVariantChips(householdId, foodId, food);
  const [text, setText] = useState(current ?? "");
  const variant = normalizeVariant(text);
  const title = t("variant.title", { name: name(names) });

  return (
    <Sheet
      title={title}
      subtitle={t("variant.now", { variant: variantLabel(food, current) })}
      onClose={onClose}
      toasts
    >
      <form
        className="flex flex-col gap-[13px] overflow-y-auto"
        onSubmit={(event) => {
          event.preventDefault();
          if (variant !== current) onSave(variant);
        }}
      >
        <VariantField value={text} chips={chips} onChange={setText} />
        <PrimaryButton type="submit" icon="check" disabled={variant === current}>
          {t("variant.save")}
        </PrimaryButton>
      </form>
    </Sheet>
  );
}
