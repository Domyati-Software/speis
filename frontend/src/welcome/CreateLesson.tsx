import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AddPage } from "../add/AddPage";
import { CreateRow } from "../add/FoodSearch";
import type { GuidePickerProps } from "../add/ReceiptList";
import { createFoodCommand } from "../data/commands";
import { toPendingFood } from "../data/map";
import { useCategories } from "../data/queries";
import { FixHeading } from "../ui/FixSheet";
import { Icon } from "../ui/Icon";
import { FoodIcon, PrimaryButton, useName } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import type { Sample } from "./demoReceipt";

export function CreateLesson({
  householdId,
  example,
  onPick,
  onClose,
}: GuidePickerProps & { householdId: string; example: Sample["newFood"] }) {
  const { t } = useTranslation();
  const name = useName();
  const categories = useCategories(householdId);
  const [stage, setStage] = useState<"confirm" | "choose" | "selected">("confirm");

  if (stage === "confirm") {
    const title = t("add.searchTitle.unknown");
    return (
      <Sheet label={title} onClose={onClose}>
        <FixHeading title={title} hint={t("add.printedLine", { line: example.printed })} />
        <ul className="m-0 list-none overflow-y-auto rounded-2xl bg-card p-0">
          <CreateRow
            tip={t("flows.welcome.demo.createTap")}
            label={t("add.createFood", { name: example.name })}
            onClick={() => setStage("choose")}
          />
        </ul>
        <button type="button" className="min-h-11 font-extrabold text-brand-ink" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </Sheet>
    );
  }

  const selected = stage === "selected";
  const info = categories?.find((category) => category.key === example.category);
  const add = () => {
    const create = createFoodCommand(example.name, {
      category: example.category,
      ...(info && { location_kind: info.location_kind, date_kind: info.date_kind }),
    });
    const food = { ...toPendingFood(create, categories), icon: example.icon };
    onPick({ food, create, variant: example.variety });
  };

  return (
    <AddPage
      title={t("flows.manual.title")}
      backLabel={t("add.receipt.back")}
      onBack={onClose}
      footer={
        <div className="px-4 pb-[max(20px,env(safe-area-inset-bottom))]">
          <PrimaryButton icon="check" onClick={add} disabled={!selected}>
            {t("add.receipt.useFood")}
          </PrimaryButton>
        </div>
      }
    >
      <div className="flex items-center gap-3 rounded-2xl bg-card p-4">
        <span className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-brand-soft">
          <FoodIcon name={example.icon} variant={example.variety} />
        </span>
        <div>
          <h2 className="m-0 text-xl font-extrabold">{example.name}</h2>
          <span className="text-sm font-bold text-ink-2">{info && name(info.name)}</span>
        </div>
      </div>
      <p
        id="variety-tip"
        role="status"
        className="m-0 rounded-2xl bg-amber-fill px-4 py-3 font-extrabold text-amber-fill-ink"
      >
        {t(selected ? "flows.welcome.demo.varietyChosen" : "flows.welcome.demo.varietyHint")}
      </p>
      <button
        type="button"
        aria-describedby="variety-tip"
        aria-pressed={selected}
        onClick={() => setStage("selected")}
        className={`pressable flex min-h-12 items-center justify-center gap-2 self-start rounded-full px-6 text-base font-extrabold ${selected ? "bg-brand text-white" : "bg-brand-soft text-brand-ink ring-2 ring-inset ring-brand"}`}
      >
        <Icon name={selected ? "check" : "plus"} size={20} />
        {example.variety}
      </button>
    </AddPage>
  );
}
