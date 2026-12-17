import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../../../add/FoodSearch";
import { MAX_UNITS } from "../../../data/apply";
import {
  checkStockCommand,
  type DeleteFoodCommand,
  deleteFoodCommand,
  lotEdit,
  type RemovalOutcome,
  renameFoodCommand,
  setExpiryCommand,
  setLevelCommand,
  setMinQuantityCommand,
  setPackSizeCommand,
  shoppingAddCommand,
} from "../../../data/commands";
import { isCounted } from "../../../data/map";
import {
  useCategoryName,
  useCommands,
  useDeleteFood,
  useFoods,
  useHistory,
  useHousehold,
  useRememberedLinks,
  useShopping,
  useStock,
} from "../../../data/queries";
import { LinkRow, LinkSheet, ShelfLifeSheet } from "../../../household/Remembered";
import { FixLotSheet, useSourceLine } from "../../../ui/FixSheet";
import type { FoodIconName } from "../../../ui/foodIcons.gen";
import { Icon, type IconName } from "../../../ui/Icon";
import { MoveSheet, useCanMove } from "../../../ui/MoveSheet";
import {
  byExpiry,
  durationLabel,
  type FoodChoice,
  formatDayMonth,
  type HistoryKind,
  type Level,
  learnedShelfLife,
  lotPrediction,
  type Names,
  predictionAt,
  relativeDay,
  type StockItem,
  shelfLifeLabel,
  shortNames,
  type TileHue,
} from "../../../ui/model";
import { NameForm } from "../../../ui/NameForm";
import {
  Avatar,
  ExpiryStack,
  LevelBars,
  PrimaryButton,
  SectionTitle,
  SkeletonList,
  SwitchRow,
  Tile,
  useEstimateReason,
  useLanguage,
  useLotName,
  useName,
  useToday,
} from "../../../ui/parts";
import { SetDateSheet } from "../../../ui/SetDateSheet";
import { SplitQuantities } from "../../../ui/SplitQuantities";
import { Stepper } from "../../../ui/Stepper";
import { canOpen, countLabel, partName, type StockAction } from "../../../ui/StockCard";
import { useTakeOut } from "../../../ui/TakeOutSheet";
import { useUndoable } from "../../../ui/toast";
import { VariantSheet } from "../../../ui/VariantSheet";

export const Route = createFileRoute("/h/$householdId/food/$foodId")({
  component: FoodDetail,
  remountDeps: ({ params }) => params,
});

type Removal = { command: DeleteFoodCommand; title: string };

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
  const lots = (stock.data ?? []).filter((item) => item.foodId === foodId).sort(byExpiry);
  const first = lots[0];
  const names = food?.names ?? first?.names;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[calc(32px+env(safe-area-inset-bottom))]">
      <div>
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void router.navigate({ to: "/h/$householdId/inventory", params: { householdId } })
          }
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
      </div>

      {!names && (stock.isPending || !foods.data) ? (
        <SkeletonList count={3} />
      ) : !names ? (
        <p className="mt-6 text-center font-semibold text-ink-2">{t("detail.gone")}</p>
      ) : (
        <>
          <FoodHeader
            householdId={householdId}
            food={food}
            names={names}
            short={food?.short ?? first?.short ?? shortNames(names.de)}
            icon={food?.icon ?? first?.icon ?? null}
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
          {food?.custom && match && (
            <div className="flex items-center gap-3 rounded-2xl bg-brand-soft p-3">
              <Tile short={match.short} icon={match.icon} tile={match.tile} />
              <div className="min-w-0">
                <p className="text-sm font-bold text-ink">
                  {t("detail.match", { name: name(match.names) })}
                </p>
                <button
                  type="button"
                  className="pressable min-h-11 text-left font-extrabold text-brand-ink underline"
                  onClick={() =>
                    setRemoval({
                      command: deleteFoodCommand(food.id, match.id),
                      title: t("detail.switchTitle", { name: name(match.names) }),
                    })
                  }
                >
                  {t("detail.migrate")}
                </button>
              </div>
            </div>
          )}
          {food && <KeepsFor householdId={householdId} food={food} lots={lots} />}
          {food && <MinQuantity householdId={householdId} food={food} />}
          {food?.custom && !food.homemade && (
            <CountedSwitch householdId={householdId} food={food} />
          )}
          <OnTheList householdId={householdId} foodId={foodId} name={name(names)} />

          {lots.length > 0 && <SectionTitle>{t("detail.batches")}</SectionTitle>}
          {lots.map((lot) => (
            <Batch key={lot.id} lot={lot} householdId={householdId} />
          ))}
          <RecognizedBy householdId={householdId} foodId={foodId} />
          <History householdId={householdId} foodId={foodId} />
          {food?.custom && (
            <button
              type="button"
              className="pressable min-h-11 font-extrabold text-danger-ink"
              onClick={() =>
                setRemoval({
                  command: deleteFoodCommand(food.id),
                  title: t("detail.deleteTitle", { name: name(food.names) }),
                })
              }
            >
              {t("detail.deleteCustom")}
            </button>
          )}
        </>
      )}
      {removal && <ConfirmFoodRemoval {...removal} onClose={() => setRemoval(null)} />}
    </div>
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

function ConfirmFoodRemoval({ command, title, onClose }: Removal & { onClose: () => void }) {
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
      <h2 className="text-lg font-extrabold">{title}</h2>
      {!refresh && (
        <p className="text-sm font-semibold text-ink-2">
          {t(target ? "detail.switchBody" : "detail.deleteBody")}
        </p>
      )}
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
          {t(refresh ? "detail.refresh" : target ? "detail.switchConfirm" : "detail.deleteConfirm")}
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
  tile,
  homemade,
  subtitle,
}: {
  householdId: string;
  food: FoodChoice | undefined;
  names: Names;
  short: Names;
  icon: FoodIconName | null;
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
    <header className="flex items-center gap-3.5">
      <Tile short={short} icon={icon} tile={tile} size="hero" homemade={homemade} />
      <div className="min-w-0 flex-1">
        <h1 className="app-display hyphens-auto text-[26px] text-brand-ink sm:text-[32px]">
          {name(names)}
        </h1>
        <div className="text-sm font-semibold text-ink-2">{subtitle}</div>
      </div>
      {food?.custom && (
        <button
          type="button"
          onClick={() => setRenaming(true)}
          aria-label={t("detail.rename")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="pencil" size={20} />
        </button>
      )}
    </header>
  );
}

/**
 * How long the food keeps in each place it is stocked or usually kept, and why Speis thinks so. A
 * tap opens the place's shelf life, to fix it.
 */
function KeepsFor({
  householdId,
  food,
  lots,
}: {
  householdId: string;
  food: FoodChoice;
  lots: readonly StockItem[];
}) {
  const { t } = useTranslation();
  const categoryName = useCategoryName(householdId);
  const reason = useEstimateReason();
  const locations = useHousehold(householdId).data?.locations ?? [];
  const [openPlace, setOpenPlace] = useState<string | null>(null);
  const lines = locations.flatMap((location) => {
    const kept =
      location.id === food.defaultLocationId || lots.some((lot) => lot.location.id === location.id);
    const prediction = kept ? predictionAt(food, location) : null;
    return prediction ? [{ food, location, prediction }] : [];
  });
  const open = lines.find((line) => line.location.id === openPlace);
  if (lines.length === 0) return null;
  return (
    <>
      <ul className="-mt-3 -mb-1 flex list-none flex-col p-0 text-[13px] font-semibold text-ink-3">
        {lines.map((line) => (
          <li key={line.location.id}>
            <button
              type="button"
              onClick={() => setOpenPlace(line.location.id)}
              className="pressable flex min-h-8 w-full items-center gap-2 rounded-lg text-left"
            >
              <Icon name="calendar" size={15} className="shrink-0" />
              <span className="min-w-0 flex-1">
                {t("detail.keeps", {
                  duration: shelfLifeLabel(line.prediction.days, line.prediction.source, t),
                  place: line.location.name,
                  reason: reason(line.prediction, categoryName(food.category)),
                })}
              </span>
              <Icon name="chevronRight" size={15} className="shrink-0" />
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <ShelfLifeSheet
          householdId={householdId}
          shelfLife={open}
          toFood={false}
          onClose={() => setOpenPlace(null)}
        />
      )}
    </>
  );
}

/** How many the household always wants at home, in pieces for a food counted by the piece. */
function MinQuantity({ householdId, food }: { householdId: string; food: FoodChoice }) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const { minQuantity } = food;
  const counted = isCounted(food);
  return (
    <>
      <SwitchRow
        title={t("detail.staple")}
        line={
          minQuantity > 0
            ? t(counted ? "detail.stapleOnPieces" : "detail.stapleOn", { count: minQuantity })
            : t("detail.stapleOff")
        }
        checked={minQuantity > 0}
        onChange={(on) => send(setMinQuantityCommand(food.id, on ? 1 : 0))}
      />
      {minQuantity > 0 && (
        <div className="-mt-2 flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
          <span className="text-base font-extrabold">
            {t(counted ? "detail.keepAtLeastPieces" : "detail.keepAtLeast")}
          </span>
          <Stepper
            value={minQuantity}
            onChange={(next) => send(setMinQuantityCommand(food.id, next))}
            fewer={t("detail.keepFewer")}
            more={t("detail.keepMore")}
            max={MAX_UNITS}
          />
        </div>
      )}
    </>
  );
}

/** A custom food counts by the piece, like eggs, or by its fill level. */
function CountedSwitch({ householdId, food }: { householdId: string; food: FoodChoice }) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const { packSize } = food;
  return (
    <>
      <SwitchRow
        title={t("detail.counted")}
        line={
          packSize === null ? t("detail.countedOff") : t("detail.countedOn", { count: packSize })
        }
        checked={packSize !== null}
        onChange={(counted) => send(setPackSizeCommand(food.id, counted ? 1 : null))}
      />
      {packSize !== null && (
        <div className="-mt-2 flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-2.5">
          <span className="text-base font-extrabold">{t("detail.packSize")}</span>
          <Stepper
            value={packSize}
            onChange={(next) => send(setPackSizeCommand(food.id, next))}
            fewer={t("detail.packFewer")}
            more={t("detail.packMore")}
          />
        </div>
      )}
    </>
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
    "pressable flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3.5 text-left text-base font-extrabold";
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

function QuantitySheet({
  lot,
  onClose,
  householdId,
}: {
  lot: StockItem;
  onClose: () => void;
  householdId: string;
}) {
  const undoable = useUndoable(householdId);
  const { t } = useTranslation();
  const name = useLotName()(lot, lot.variant);
  const [total, setTotal] = useState(lot.units);
  const change = total - lot.units;
  const [eaten, setEaten] = useState<number | null>(null);
  const removed = -change;
  function save(outcome: RemovalOutcome = "gone") {
    const command = checkStockCommand(lot.foodId, [lotEdit(lot, total, outcome)]);
    const message =
      change > 0
        ? t("detail.addedMore", { name, count: change })
        : typeof outcome === "object"
          ? t("flows.waste.headline", { eaten: outcome.eaten, thrown: removed - outcome.eaten })
          : t(`actions.done.${outcome}`, { name: removed > 1 ? `${name} ×${removed}` : name });
    onClose();
    undoable(command, message);
  }

  return (
    <Sheet label={t("detail.quantityTitle")} onClose={onClose}>
      <div className="flex flex-col gap-3 overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          {eaten !== null && (
            <button
              type="button"
              aria-label={t("common.back")}
              onClick={() => setEaten(null)}
              className="pressable flex size-10 shrink-0 items-center justify-center rounded-full bg-track"
            >
              <Icon name="back" size={20} />
            </button>
          )}
          <div className="min-w-0">
            <h2 aria-live="polite" className="m-0 text-[21px] font-extrabold leading-tight">
              {eaten !== null
                ? t("detail.splitTitle", { count: removed })
                : change < 0
                  ? t("detail.whatHappened")
                  : t("detail.quantityTitle")}
            </h2>
            <p className="mt-1 mb-0 break-words text-sm font-semibold text-ink-2">
              {name} · {lot.location.name}
            </p>
          </div>
          {eaten === null ? (
            <ExpiryStack item={lot} />
          ) : (
            <span className="shrink-0 text-sm font-bold tabular-nums text-ink-2">
              {lot.units} → {total}
            </span>
          )}
        </div>
        {eaten !== null ? (
          <>
            <SplitQuantities removed={removed} eaten={eaten} onChange={setEaten} />
            <PrimaryButton icon="check" onClick={() => save({ eaten })}>
              {t("common.save")}
            </PrimaryButton>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs font-bold text-ink-2">
                  {change < 0 ? t("detail.fewer", { count: -change }) : t("detail.batchTotal")}
                </span>
                <span className="text-lg font-extrabold tabular-nums">
                  {change !== 0 && <span className="text-ink-2">{lot.units} → </span>}
                  {countLabel(t, { ...lot, units: total }) ?? total}
                </span>
              </div>
              <Stepper
                value={total}
                onChange={setTotal}
                min={0}
                max={lot.units + MAX_UNITS}
                fewer={t("add.fewer")}
                more={t("add.more")}
              />
            </div>
            {change < 0 ? (
              <div className="flex min-h-14 gap-1.5">
                <ActionButton
                  icon="check"
                  label={t("actions.eaten")}
                  onClick={() => save("eaten")}
                />
                <ActionButton
                  icon="bin"
                  label={t("actions.discarded")}
                  onClick={() => save("discarded")}
                />
                {removed >= 2 && (
                  <ActionButton
                    icon="split"
                    label={t("detail.split")}
                    onClick={() => setEaten(removed - 1)}
                  />
                )}
                <ActionButton
                  icon="question"
                  label={t("actions.gone")}
                  onClick={() => save("gone")}
                />
              </div>
            ) : (
              <PrimaryButton
                disabled={change === 0}
                icon={change ? "plus" : undefined}
                onClick={() => save()}
              >
                {change
                  ? t("detail.addAmount", {
                      amount: countLabel(t, { ...lot, units: change }) ?? change,
                    })
                  : t("common.save")}
              </PrimaryButton>
            )}
          </>
        )}
        <button
          type="button"
          onClick={onClose}
          className="-my-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}

const LEVELS: Level[] = ["low", "half", "full"];

function Batch({ lot, householdId }: { lot: StockItem; householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const lotName = useLotName();
  const { send } = useCommands(householdId);
  const undoable = useUndoable(householdId);
  const [editing, setEditing] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [naming, setNaming] = useState(false);
  const [fixing, setFixing] = useState(false);
  const canMove = useCanMove(householdId);
  const source = useSourceLine(householdId, lot);

  const takeOut = useTakeOut(householdId);
  const act = (action: StockAction) => takeOut.act(lot, action);

  return (
    <article className="flex flex-col gap-3 rounded-[18px] bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <h2 className="m-0 min-w-0 text-base font-extrabold max-[360px]:text-sm">
            <button
              type="button"
              onClick={() => setMoving(true)}
              disabled={!canMove}
              aria-label={t("detail.moveLabel", { place: lot.location.name })}
              className="pressable -my-2 -ml-1 inline-flex min-h-11 items-center gap-1 rounded-xl px-1 text-left"
            >
              <span className="break-words">{lot.location.name}</span>
              {canMove && <Icon name="chevronDown" size={16} className="text-ink-2" />}
            </button>
          </h2>
          <button
            type="button"
            aria-label={t("detail.adjustQuantity", { name: lotName(lot, lot.variant) })}
            aria-haspopup="dialog"
            onClick={() => setAdjusting(true)}
            className="pressable -my-2 flex min-h-11 items-center rounded-full"
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-track py-1 pr-1.5 pl-2.5 text-[13px] font-bold text-ink-2 tabular-nums">
              {countLabel(t, lot) ?? `×${lot.units}`}
              <Icon name="plusMinus" size={14} className="text-brand-ink" />
            </span>
          </button>
        </div>
        <button
          type="button"
          onClick={() => setEditing(!editing)}
          aria-expanded={editing}
          aria-label={t("detail.changeDate")}
          className="pressable -my-2 flex min-h-11 items-center gap-1 rounded-xl"
        >
          <ExpiryStack item={lot} />
          <Icon name="pencil" size={16} className="text-ink-2" />
        </button>
      </div>

      {moving && (
        <MoveSheet householdId={householdId} item={lot} onClose={() => setMoving(false)} />
      )}
      {naming && (
        <VariantSheet householdId={householdId} item={lot} onClose={() => setNaming(false)} />
      )}
      {fixing && lot.source && (
        <FixLotSheet
          householdId={householdId}
          item={{ ...lot, source: lot.source }}
          onClose={() => setFixing(false)}
        />
      )}
      {takeOut.sheet}

      {adjusting && (
        <QuantitySheet
          key={lot.units}
          lot={lot}
          onClose={() => setAdjusting(false)}
          householdId={householdId}
        />
      )}

      {!lot.counted && (
        <fieldset
          aria-label={t("detail.levelLabel")}
          className="m-0 min-w-0 border-0 flex gap-1 rounded-[14px] bg-track p-1"
        >
          {LEVELS.map((level) => {
            const on = lot.level === level;
            return (
              <button
                key={level}
                type="button"
                aria-pressed={on}
                onClick={() => send(setLevelCommand(lot, level))}
                className={`pressable flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[11px] text-sm font-bold ${on ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
              >
                <LevelBars level={level} />
                {t(`levelShort.${level}`)}
              </button>
            );
          })}
        </fieldset>
      )}

      {editing && (
        <SetDateSheet
          name={`${lotName(lot, lot.variant)} · ${lot.location.name}`}
          current={lot}
          estimated={lot.estimated}
          prediction={lotPrediction(lot)}
          units={lot.units}
          onClose={() => setEditing(false)}
          onSave={(choice) => {
            setEditing(false);
            const learned = learnedShelfLife({ ...lot, ...choice, estimated: false });
            undoable(
              setExpiryCommand(lot, choice.expiresOn, choice.dateKind, { units: choice.units }),
              learned === null
                ? t("flows.setDate.saved", {
                    name: partName(lotName(lot, lot.variant), lot, choice.units),
                  })
                : t("flows.setDate.learned", {
                    name: lotName(lot, lot.variant),
                    duration: durationLabel(learned, t),
                    place: lot.location.name,
                  }),
            );
          }}
        />
      )}

      <div className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink-3">
        <button
          type="button"
          onClick={() => setNaming(true)}
          aria-label={t("variant.change")}
          className="-my-1 flex min-h-8 items-center gap-2 self-start rounded-lg text-left"
        >
          <Icon name="pencil" size={15} />
          <span className={lot.variant ? "font-extrabold text-ink" : ""}>
            {lot.variant ?? t("variant.none")}
          </span>
          <span className="font-extrabold text-brand-ink">{t("variant.change")}</span>
        </button>
        {lot.source && (
          <span className="-my-1 flex min-h-8 items-center gap-2">
            <Icon name={lot.source.source === "barcode" ? "barcode" : "receipt"} size={15} />
            <span className="min-w-0 flex-1 truncate">{source}</span>
            <button
              type="button"
              onClick={() => setFixing(true)}
              className="-my-1.5 min-h-11 shrink-0 rounded-lg px-1 font-extrabold text-brand-ink"
            >
              {t("fix.notThis", { food: lotName(lot, null) })}
            </button>
          </span>
        )}
        {lot.counted ? null : lot.openedOn ? (
          <span className="flex items-center gap-2">
            <Icon name="opened" size={15} />
            {t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })}
          </span>
        ) : (
          <span className="flex items-center gap-2">
            <Icon name="sealed" size={15} />
            {t("stock.sealed")}
          </span>
        )}
        {lot.estimated && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="-my-1 flex min-h-8 items-center gap-2 self-start rounded-lg text-left font-extrabold text-brand-ink"
          >
            <Icon name="calendar" size={15} />
            {t("flows.setDate.setRealDate")}
          </button>
        )}
        {lot.confirmedOn !== lot.addedOn && (
          <span className="flex items-center gap-2">
            <Icon name="check" size={15} />
            {t("detail.confirmed", { when: relativeDay(lot.confirmedOn, today, t, language) })}
          </span>
        )}
        <span className="flex items-center gap-2">
          <Icon name="plus" size={15} />
          {t("detail.added", { when: formatDayMonth(lot.addedOn, language) })}
          {lot.addedBy && <Avatar member={lot.addedBy} />}
        </span>
      </div>

      <div className="flex gap-1.5">
        <ActionButton
          icon="check"
          label={t("actions.eaten")}
          primary
          onClick={() => act("eaten")}
        />
        <ActionButton icon="bin" label={t("actions.discarded")} onClick={() => act("discarded")} />
        <ActionButton
          icon="box"
          label={t("actions.move")}
          disabled={!canMove}
          onClick={() => setMoving(true)}
        />
        <ActionButton
          icon="opened"
          label={lot.openedOn ? t("actions.isOpen") : t("actions.open")}
          disabled={!canOpen(lot)}
          onClick={() => act("open")}
        />
      </div>
    </article>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  primary = false,
  disabled = false,
  className = "",
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`pressable flex min-h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-[3px] rounded-[13px] border-[1.5px] text-xs font-bold disabled:border-transparent disabled:bg-track disabled:text-ink-2 ${primary ? "border-brand bg-brand text-white" : `border-line bg-card text-ink ${className}`}`}
    >
      <Icon name={icon} size={20} />
      {label}
    </button>
  );
}

const HISTORY_ICON: Record<HistoryKind, IconName> = {
  added: "plus",
  opened: "opened",
  level_set: "down",
  used_up: "check",
  discarded: "bin",
  gone: "close",
  frozen: "snow",
  expiry_set: "calendar",
  confirmed: "fridgeCheck",
  moved: "box",
};

/** The codes and lines that add this food, so someone can find why the salt jar holds ham. */
function RecognizedBy({ householdId, foodId }: { householdId: string; foodId: string }) {
  const { t } = useTranslation();
  const links = useRememberedLinks(householdId)?.filter((link) => link.food?.id === foodId);
  const [open, setOpen] = useState<{ source: string; key: string } | null>(null);
  if (!links || links.length === 0) return null;
  const current = open && links.find((l) => l.source === open.source && l.key === open.key);
  return (
    <section aria-label={t("remembers.byFood")} className="mt-1 flex flex-col gap-1.5">
      <SectionTitle
        aside={
          <Link
            to="/h/$householdId/remembers"
            params={{ householdId }}
            search={{ food: foodId }}
            className="inline-flex min-h-11 items-center text-[13px] font-extrabold text-brand-ink no-underline"
          >
            {t("remembers.showAll")}
          </Link>
        }
      >
        {t("remembers.byFood")}
      </SectionTitle>
      <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
        {links.slice(0, 3).map((link) => (
          <LinkRow key={`${link.source}:${link.key}`} link={link} onOpen={() => setOpen(link)} />
        ))}
      </ul>
      {current && (
        <LinkSheet householdId={householdId} link={current} onClose={() => setOpen(null)} />
      )}
    </section>
  );
}

function History({ householdId, foodId }: { householdId: string; foodId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const history = useHistory(householdId, foodId);
  if (!history.data || history.data.length === 0) return null;
  return (
    <section className="mt-1 flex flex-col gap-1.5">
      <SectionTitle>{t("detail.history")}</SectionTitle>
      <ol className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
        {history.data.slice(0, 12).map((entry) => (
          <li
            key={entry.id}
            className="flex min-h-12 items-center gap-3 border-divider border-t px-3.5 text-sm font-semibold first:border-t-0"
          >
            <span className="flex size-8 items-center justify-center rounded-[10px] bg-chip text-chip-ink">
              <Icon name={HISTORY_ICON[entry.kind]} size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-bold">
                {t(`history.${entry.kind}`)}
                {entry.level && ` · ${t(`levelShort.${entry.level}`)}`}
              </span>
              <span className="block text-xs text-ink-2">{entry.location}</span>
            </span>
            <span className="text-xs text-ink-2">{relativeDay(entry.on, today, t, language)}</span>
            {entry.by && <Avatar member={entry.by} />}
          </li>
        ))}
      </ol>
    </section>
  );
}
