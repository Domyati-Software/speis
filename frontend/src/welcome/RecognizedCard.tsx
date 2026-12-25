import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { Tile, useLanguage, useName } from "../ui/parts";
import { recognizedFoods, type Sample } from "./demoReceipt";

/**
 * What the scan got right on its own, above the lines it still asks about. It tells how Speis
 * read the receipt, so it stays the same while the person fixes lines.
 */
export function RecognizedCard({ sample, canFix }: { sample: Sample; canFix: boolean }) {
  const { t } = useTranslation();
  const name = useName();
  const language = useLanguage();
  const foods = recognizedFoods(sample);
  const names = new Intl.ListFormat(language).format(foods.map((food) => name(food.names)));
  return (
    <div role="status" className="surface-report p-4">
      <h2 className="feature-title m-0 text-white">
        {t("flows.welcome.demo.recognized", { known: foods.length, total: sample.items.length })}
      </h2>
      <div role="img" aria-label={names} className="-mr-1 mt-3.5 flex max-w-sm justify-between">
        {foods.map((food, index) => (
          <span
            key={food.id}
            className="pop-in relative [animation-fill-mode:backwards]"
            style={{ animationDelay: `calc(var(--stagger) * ${index})` }}
          >
            <Tile short={food.short} icon={food.icon} tile={food.tile} size="sm" />
            <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-card text-brand-ink shadow-[0_0_0_2px_var(--color-forest-card)]">
              <Icon name="check" size={10} />
            </span>
          </span>
        ))}
      </div>
      {canFix && (
        <p className="mt-3.5 mb-0 text-balance text-sm font-semibold">
          {t("flows.welcome.demo.fixOrGuide")}
        </p>
      )}
    </div>
  );
}
