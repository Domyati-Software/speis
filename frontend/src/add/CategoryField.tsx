import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import type { CategoryInfo } from "../data/map";
import { Icon } from "../ui/Icon";
import { type Category, shortNames } from "../ui/model";
import { SectionLabel, Tile, useName } from "../ui/parts";
import { MissingBadge } from "./DraftForm";

/** The required category of a new product, with the likely ones a tap away while it is missing. */
export function CategoryField({
  ref,
  chosen,
  prefilled,
  suggested,
  disabled,
  onOpen,
  onPick,
}: {
  ref: Ref<HTMLButtonElement>;
  chosen: CategoryInfo | undefined;
  /** Whether Speis chose it from the receipt or the barcode. */
  prefilled: boolean;
  suggested: readonly CategoryInfo[];
  disabled: boolean;
  onOpen: () => void;
  onPick: (key: Category) => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  return (
    <div className="flex flex-col gap-2">
      <span className="flex items-center justify-between gap-2">
        <SectionLabel htmlFor="new-product-category">{t("flows.manual.category")}</SectionLabel>
        {!chosen && <MissingBadge>{t("flows.manual.missing")}</MissingBadge>}
        {prefilled && (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-chip px-2 py-0.5 text-xs font-extrabold text-ink-2">
            {t("flows.manual.prefilled")}
          </span>
        )}
      </span>
      <button
        ref={ref}
        id="new-product-category"
        type="button"
        data-category={chosen?.key ?? ""}
        aria-describedby={chosen ? undefined : "new-product-category-hint"}
        disabled={disabled}
        onClick={onOpen}
        className={`pressable flex min-h-[56px] w-full items-center gap-3 rounded-2xl border-[1.5px] bg-card px-3 py-2 text-left focus:border-focus disabled:opacity-50 ${
          chosen
            ? "border-line pointer-hover:border-brand/60"
            : "border-amber-line pointer-hover:border-brand"
        }`}
      >
        {chosen ? (
          <>
            <CategoryTile category={chosen} />
            <span className="min-w-0 flex-1 truncate max-[15rem]:whitespace-normal text-base font-extrabold text-ink">
              {name(chosen.name)}
            </span>
            <span className="shrink-0 text-xs font-extrabold text-brand-ink">
              {t("flows.manual.change")}
            </span>
            <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
          </>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="flex size-[34px] shrink-0 items-center justify-center rounded-lg bg-amber-fill/20 text-amber-ink"
            >
              <Icon name="box" size={18} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate max-[15rem]:whitespace-normal text-base font-extrabold leading-tight text-ink">
                {t("flows.manual.chooseCategory")}
              </span>
              <span
                id="new-product-category-hint"
                className="mt-0.5 block text-note font-semibold leading-snug text-ink-2"
              >
                {t("flows.manual.categoryHint")}
              </span>
            </span>
            <Icon name="chevronRight" size={18} className="shrink-0 text-amber-ink" />
          </>
        )}
      </button>
      {!chosen && suggested.length > 0 && (
        <fieldset
          aria-label={t("flows.manual.matchingCategories")}
          className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
        >
          <span className="mx-1 w-full text-note font-semibold text-ink-2">
            {t("flows.manual.matchingCategories")}
          </span>
          {suggested.map((category) => (
            <button
              key={category.key}
              type="button"
              onClick={() => onPick(category.key)}
              className="pressable pointer-hover:border-brand inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-2xl border-[1.5px] border-line bg-card py-1.5 pr-3.5 pl-2 text-left text-sm font-extrabold text-ink"
            >
              <CategoryTile category={category} />
              <span className="min-w-0">{name(category.name)}</span>
            </button>
          ))}
        </fieldset>
      )}
    </div>
  );
}

function CategoryTile({ category }: { category: CategoryInfo }) {
  const name = useName();
  return (
    <Tile
      short={shortNames(name(category.name))}
      icon={category.icon}
      tile={category.tile}
      size="sm"
    />
  );
}
