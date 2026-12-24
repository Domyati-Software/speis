import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../../../add/FoodSearch";
import {
  type DeleteFoodCommand,
  deleteFoodCommand,
  renameFoodCommand,
  setFoodIconCommand,
  shoppingAddCommand,
} from "../../../data/commands";
import { isCounted } from "../../../data/map";
import {
  useCategoryName,
  useCommands,
  useDeleteFood,
  useFoods,
  useShopping,
  useStock,
} from "../../../data/queries";
import { Batch } from "../../../food/BatchCard";
import { History, ProductSettings, RecognizedBy } from "../../../food/FoodSections";
import { AppHeader } from "../../../ui/AppHeader";
import { EditableFoodTile } from "../../../ui/FoodIconPicker";
import type { FoodIconName } from "../../../ui/foodIcons.gen";
import { Icon } from "../../../ui/Icon";
import {
  byExpiry,
  type FoodChoice,
  findDuplicateCustomFood,
  type Names,
  shortNames,
  type TileHue,
} from "../../../ui/model";
import { NameForm } from "../../../ui/NameForm";
import { SectionTitle, SkeletonList, Tile, useName } from "../../../ui/parts";
import { countLabel } from "../../../ui/StockCard";
import { useUndoable } from "../../../ui/toast";

export const Route = createFileRoute("/h/$householdId/food/$foodId")({
  component: FoodDetail,
  remountDeps: ({ params }) => params,
});

const MERGE_COPY = {
  catalog: {
    banner: "detail.match",
    action: "detail.migrate",
    title: "detail.switchTitle",
    body: "detail.switchBody",
    confirm: "detail.switchConfirm",
  },
  duplicate: {
    banner: "detail.duplicateMatch",
    action: "detail.mergeDuplicate",
    title: "detail.mergeTitle",
    body: "detail.mergeBody",
    confirm: "detail.mergeConfirm",
  },
} as const;

type Removal = {
  command: DeleteFoodCommand;
  title: string;
  bodyKey: "detail.deleteBody" | "detail.switchBody" | "detail.mergeBody";
  confirmKey: "detail.deleteConfirm" | "detail.switchConfirm" | "detail.mergeConfirm";
};

function FoodDetail() {
  const { t } = useTranslation();
  const { householdId, foodId } = Route.useParams();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const [removal, setRemoval] = useState<Removal | null>(null);
  const name = useName();
  const categoryName = useCategoryName(householdId);
  const foods = useFoods(householdId);
  const stock = useStock(householdId);
  const food = foods.data?.find((f) => f.id === foodId);
  const match = food?.catalogMatchId
    ? foods.data?.find((f) => f.id === food.catalogMatchId)
    : undefined;
  const duplicate = !match ? findDuplicateCustomFood(food, foods.data) : undefined;
  const mergeTarget = match ?? duplicate;
  const mergeCopy = MERGE_COPY[match ? "catalog" : "duplicate"];
  const lots = (stock.data ?? []).filter((item) => item.foodId === foodId).sort(byExpiry);
  const first = lots[0];
  const names = food?.names ?? first?.names;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);

  return (
    <>
      <AppHeader householdId={householdId} wideOnly />
      <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[calc(32px+env(safe-area-inset-bottom))] lg:min-h-0 lg:max-w-6xl lg:px-8 lg:pt-8 lg:pb-12">
        <div>
          <button
            type="button"
            aria-label={t("common.back")}
            onClick={() =>
              canGoBack
                ? router.history.back()
                : void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } })
            }
            className="pressable nav-button"
          >
            <Icon name="back" size={20} />
          </button>
        </div>

        {!names && (stock.isPending || !foods.data) ? (
          <SkeletonList count={3} />
        ) : !names ? (
          <div className="mt-6 flex flex-col items-center gap-3 text-center">
            <p className="m-0 font-semibold text-ink-2">{t("detail.gone")}</p>
            <Link
              to="/h/$householdId/inventory"
              params={{ householdId }}
              className="pressable action-secondary action-inline"
            >
              {t("detail.backToInventory")}
            </Link>
          </div>
        ) : (
          <div className="page-enter flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-8">
            <div className="flex min-w-0 flex-col gap-4">
              <FoodHeader
                householdId={householdId}
                food={food}
                names={names}
                short={food?.short ?? first?.short ?? shortNames(names.de)}
                icon={food?.icon ?? first?.icon ?? null}
                variant={
                  lots.every((lot) => lot.variant === first?.variant) ? first?.variant : null
                }
                tile={food?.tile ?? first?.tile ?? "grey"}
                homemade={food?.homemade ?? first?.homemade ?? false}
                subtitle={`${categoryName(food?.category ?? first?.category ?? "pantry")} · ${
                  units > 0
                    ? (food ? isCounted(food) : first?.counted)
                      ? countLabel(t, {
                          counted: true,
                          units,
                          homemade: food?.homemade ?? first?.homemade ?? false,
                        })
                      : t("detail.inStock", { count: units })
                    : t("detail.noneLeft")
                }`}
              />
              {food?.custom && mergeTarget && (
                <div className="flex items-center gap-3 rounded-2xl bg-brand-soft p-3">
                  <Tile short={mergeTarget.short} icon={mergeTarget.icon} tile={mergeTarget.tile} />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink">
                      {t(mergeCopy.banner, { name: name(mergeTarget.names) })}
                    </p>
                    <button
                      type="button"
                      className="pressable min-h-11 text-left font-extrabold text-brand-ink underline"
                      onClick={() =>
                        setRemoval({
                          command: deleteFoodCommand(food.id, mergeTarget.id),
                          title: t(mergeCopy.title, { name: name(mergeTarget.names) }),
                          bodyKey: mergeCopy.body,
                          confirmKey: mergeCopy.confirm,
                        })
                      }
                    >
                      {t(mergeCopy.action)}
                    </button>
                  </div>
                </div>
              )}

              {lots.length > 1 && <SectionTitle>{t("detail.batches")}</SectionTitle>}
              {lots.map((lot) => (
                <Batch key={lot.id} lot={lot} householdId={householdId} />
              ))}
            </div>

            <div className="flex min-w-0 flex-col gap-4">
              <OnTheList householdId={householdId} foodId={foodId} name={name(names)} />

              <div className="flex flex-col divide-y divide-divider surface-group">
                {food && (
                  <ProductSettings
                    householdId={householdId}
                    food={food}
                    lots={lots}
                    onDelete={() =>
                      setRemoval({
                        command: deleteFoodCommand(food.id),
                        title: t("detail.deleteTitle", { name: name(food.names) }),
                        bodyKey: "detail.deleteBody",
                        confirmKey: "detail.deleteConfirm",
                      })
                    }
                  />
                )}

                <RecognizedBy householdId={householdId} foodId={foodId} />
                <History householdId={householdId} foodId={foodId} />
              </div>
            </div>
          </div>
        )}
        {removal && <ConfirmFoodRemoval {...removal} onClose={() => setRemoval(null)} />}
      </div>
    </>
  );
}

function removalError(reason: ReturnType<typeof useDeleteFood>["data"]) {
  switch (reason) {
    case "food_in_use":
      return "detail.inUse";
    case "recipe_conflict":
      return "detail.recipeConflict";
    case "shopping_conflict":
      return "detail.shoppingConflict";
    case "incompatible_units":
      return "detail.unitConflict";
    case "food_not_found":
    case "invalid_entry":
      return "detail.productChanged";
    case "refresh":
      return "detail.refreshFailed";
    default:
      return "detail.removeFailed";
  }
}

function ConfirmFoodRemoval({
  command,
  title,
  bodyKey,
  confirmKey,
  onClose,
}: Removal & { onClose: () => void }) {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const router = useRouter();
  const remove = useDeleteFood(householdId);
  const target = command.replacement_id;
  const refresh = remove.data === "refresh" || (remove.isPending && remove.variables === "refresh");
  const stale = remove.data === "food_not_found" || remove.data === "invalid_entry";
  const confirm = () => {
    remove.mutate(refresh ? "refresh" : command, {
      onSuccess: (error) => {
        if (error) return;
        if (target) {
          void router.navigate({
            to: "/h/$householdId/food/$foodId",
            params: { householdId, foodId: target },
            replace: true,
          });
        } else {
          void router.navigate({
            to: "/h/$householdId/inventory",
            params: { householdId },
            replace: true,
          });
        }
      },
    });
  };
  return (
    <Sheet
      label={title}
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
    >
      <h2 className="sheet-title">{title}</h2>
      {!refresh && <p className="text-sm font-semibold text-ink-2">{t(bodyKey)}</p>}
      {(remove.isError || remove.data) && (
        <p role="alert" className="text-sm font-bold text-danger-ink">
          {t(removalError(remove.data))}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={remove.isPending}
          onClick={onClose}
          className="pressable min-h-11 flex-1 rounded-full bg-track font-extrabold text-ink"
        >
          {t(refresh ? "detail.close" : "common.cancel")}
        </button>
        <button
          type="button"
          disabled={remove.isPending || stale}
          onClick={confirm}
          className={`pressable min-h-11 flex-1 rounded-full font-extrabold text-white disabled:opacity-50 ${target || refresh ? "bg-brand" : "bg-danger"}`}
        >
          {t(refresh ? "detail.refresh" : confirmKey)}
        </button>
      </div>
    </Sheet>
  );
}

function FoodHeader({
  householdId,
  food,
  names,
  short,
  icon,
  variant,
  tile,
  homemade,
  subtitle,
}: {
  householdId: string;
  food: FoodChoice | undefined;
  names: Names;
  short: Names;
  icon: FoodIconName | null;
  variant?: string | null;
  tile: TileHue;
  homemade: boolean;
  subtitle: string;
}) {
  const { t } = useTranslation();
  const name = useName();
  const { send } = useCommands(householdId);
  const [renaming, setRenaming] = useState(false);
  if (renaming && food) {
    return (
      <NameForm
        maxLength={80}
        label={t("detail.nameLabel")}
        initial={name(names)}
        submitLabel={t("common.save")}
        onCancel={() => setRenaming(false)}
        onSubmit={async (next) => {
          send(renameFoodCommand(food.id, next));
          setRenaming(false);
        }}
      />
    );
  }
  return (
    <header className="flex items-center gap-3.5 rounded-3xl bg-panel px-4 py-5 sm:px-6">
      {food ? (
        <EditableFoodTile
          householdId={householdId}
          short={short}
          icon={icon}
          defaultIcon={food.defaultIcon ?? null}
          variant={variant}
          tile={tile}
          size="hero"
          homemade={homemade}
          category={food.category}
          onPick={(next) => send(setFoodIconCommand(food.id, next))}
        />
      ) : (
        <Tile
          short={short}
          icon={icon}
          variant={variant}
          tile={tile}
          size="hero"
          homemade={homemade}
        />
      )}
      <div className="min-w-0 flex-1">
        <h1 className="detail-title hyphens-auto">{name(names)}</h1>
        <div className="mt-1 text-sm font-bold text-ink-2 [overflow-wrap:anywhere]">{subtitle}</div>
      </div>
      {food?.custom && (
        <button
          type="button"
          onClick={() => setRenaming(true)}
          aria-label={t("detail.rename")}
          className="pressable nav-button"
        >
          <Icon name="pencil" size={20} />
        </button>
      )}
    </header>
  );
}

/** One tap to put this food on the list, or where to find it when it already is. */
function OnTheList({
  householdId,
  foodId,
  name,
}: {
  householdId: string;
  foodId: string;
  name: string;
}) {
  const { t } = useTranslation();
  const shopping = useShopping(householdId).data;
  const undoable = useUndoable(householdId);
  if (!shopping) return null;
  const [listed, another] = shopping.filter((item) => item.foodId === foodId && !item.checked);
  const row =
    "pressable flex min-h-14 items-center gap-3 rounded-2xl border border-green-line/40 bg-basket px-3.5 text-left text-base font-extrabold";
  if (listed) {
    return (
      <Link
        to="/h/$householdId/shopping"
        params={{ householdId }}
        className={`${row} text-ink no-underline`}
      >
        <Icon name="basket" className="text-brand-ink" />
        <span className="min-w-0 flex-1">
          {t("detail.onList")}
          {!another && listed.units > 1 && ` ×${listed.units}`}
        </span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={() =>
        undoable(shoppingAddCommand({ food_id: foodId }), t("detail.putOnList", { name }))
      }
      className={`${row} text-brand-ink`}
    >
      <Icon name="basket" />
      <span className="min-w-0 flex-1">{t("detail.addToList")}</span>
      <Icon name="plus" size={20} />
    </button>
  );
}
