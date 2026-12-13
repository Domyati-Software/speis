import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_UNITS } from "../../../data/apply";
import {
  addMoreCommand,
  renameFoodCommand,
  setExpiryCommand,
  setLevelCommand,
  setMinQuantityCommand,
  setPackSizeCommand,
  shoppingAddCommand,
} from "../../../data/commands";
import {
  useCategoryName,
  useCommands,
  useFoods,
  useHistory,
  useRememberedLinks,
  useShopping,
  useStock,
} from "../../../data/queries";
import { LinkRow, LinkSheet } from "../../../household/Remembered";
import { FixLotSheet, useSourceLine } from "../../../ui/FixSheet";
import type { FoodIconName } from "../../../ui/foodIcons.gen";
import { Icon, type IconName } from "../../../ui/Icon";
import { MoveSheet, useCanMove } from "../../../ui/MoveSheet";
import {
  byExpiry,
  type FoodChoice,
  formatDayMonth,
  type HistoryKind,
  type Level,
  type Names,
  relativeDay,
  type StockItem,
  shortNames,
  type TileHue,
} from "../../../ui/model";
import { NameForm } from "../../../ui/NameForm";
import {
  AutoRestockControl,
  Avatar,
  LevelBars,
  Pill,
  SectionTitle,
  Segmented,
  SkeletonList,
  Stepper,
  SwitchRow,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useName,
  useToday,
} from "../../../ui/parts";
import { SetDateSheet } from "../../../ui/SetDateSheet";
import { ShoppingStockSheet } from "../../../ui/ShoppingStockSheet";
import { canOpen, countLabel, partName, StockButton } from "../../../ui/StockCard";
import { matchingStockLots } from "../../../ui/shoppingStockCheck";
import { useTakeOut } from "../../../ui/TakeOutSheet";
import { useUndoable } from "../../../ui/toast";
import { VariantSheet } from "../../../ui/VariantSheet";

export const Route = createFileRoute("/h/$householdId/food/$foodId")({
  component: FoodDetail,
});

function FoodDetail() {
  const { t } = useTranslation();
  const { householdId, foodId } = Route.useParams();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const name = useName();
  const categoryName = useCategoryName(householdId);
  const foods = useFoods(householdId);
  const stock = useStock(householdId);
  const food = foods.data?.find((f) => f.id === foodId);
  const lots = (stock.data ?? []).filter((item) => item.foodId === foodId).sort(byExpiry);
  const first = lots[0];
  const names = food?.names ?? first?.names;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);

  const takeOut = useTakeOut(householdId);
  const undoable = useUndoable(householdId);
  const shoppingControls = names && (
    <>
      {food && (
        <section className="flex flex-col gap-2">
          <SectionTitle>{t("detail.autoRestock")}</SectionTitle>
          <AutoRestockControl
            value={food.minQuantity}
            onChange={(value) =>
              undoable(
                setMinQuantityCommand(food.id, value),
                t("detail.minimumSaved", { name: name(food.names), count: value }),
              )
            }
          />
        </section>
      )}
      {food && <OnTheList householdId={householdId} food={food} lots={lots} />}
    </>
  );

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[calc(88px+env(safe-area-inset-bottom))]">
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

      {!names ? (
        <SkeletonList count={3} />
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
              units > 0 ? t("detail.inStock", { count: units }) : t("detail.noneLeft")
            }`}
          />
          {lots.length > 0 && <SectionTitle>{t("detail.batches")}</SectionTitle>}
          {lots.map((lot) => (
            <Batch key={lot.id} lot={lot} householdId={householdId} act={takeOut.act}>
              {lots.length === 1 && shoppingControls}
            </Batch>
          ))}
          {lots.length !== 1 && shoppingControls}
          {takeOut.sheet}
          {food?.custom && !food.homemade && (
            <CountedSwitch householdId={householdId} food={food} />
          )}
          <RecognizedBy householdId={householdId} foodId={foodId} />
          <History householdId={householdId} foodId={foodId} />
        </>
      )}
    </div>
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
    <header className="flex items-center gap-4">
      <span className="rounded-full bg-card p-1 ring-1 ring-line [&>[data-tile]]:rounded-full">
        <Tile short={short} icon={icon} tile={tile} size="xl" homemade={homemade} />
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="m-0 break-words text-[28px] font-semibold leading-tight tracking-[-0.5px]">
          {name(names)}
        </h1>
        <div className="text-sm text-ink-2">{subtitle}</div>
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
          <span className="text-sm font-semibold">{t("detail.packSize")}</span>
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

function OnTheList({
  householdId,
  food,
  lots,
}: {
  householdId: string;
  food: FoodChoice;
  lots: StockItem[];
}) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const name = useName()(food.names);
  const foodId = food.id;
  const shopping = useShopping(householdId).data;
  const undoable = useUndoable(householdId);
  if (!shopping) return null;
  const listed = shopping.find((item) => item.foodId === foodId && !item.checked);
  const row =
    "pressable flex min-h-12 w-full items-center gap-3 rounded-2xl border border-brand-ink/25 bg-brand-soft px-4 text-left text-sm font-semibold";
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
          {listed.units > 1 && ` ×${listed.units}`}
        </span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>
    );
  }
  const add = () => {
    if (lots.length > 1) setChecking(true);
    else undoable(shoppingAddCommand({ food_id: foodId }), t("detail.putOnList", { name }));
  };
  return (
    <>
      <button type="button" onClick={add} className={`${row} text-brand-ink`}>
        <span className="min-w-0 flex-1">{t("detail.addToList")}</span>
        <Icon name="plus" size={20} />
      </button>
      {checking && (
        <ShoppingStockSheet
          householdId={householdId}
          check={{ food, variant: null, quantity: 1, lots: matchingStockLots(lots, foodId, null) }}
          otherUnits={0}
          alreadyListed={shopping.find((item) => item.foodId === foodId && item.variant === null)}
          onClose={() => setChecking(false)}
        />
      )}
    </>
  );
}

const LEVELS: Level[] = ["low", "half", "full"];

function Batch({
  lot,
  householdId,
  act,
  children,
}: {
  lot: StockItem;
  householdId: string;
  act: ReturnType<typeof useTakeOut>["act"];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const lotName = useLotName();
  const name = lotName(lot, lot.variant);
  const badge = useBadge()(lot);
  const undoable = useUndoable(householdId);
  const [sheet, setSheet] = useState<"date" | "move" | "variant" | "fix" | null>(null);
  const close = () => setSheet(null);
  const canMove = useCanMove(householdId);
  const source = useSourceLine(householdId, lot);
  const amount = lot.packSize === 1 ? lot.units : (countLabel(t, lot) ?? lot.units);
  const tag =
    "inline-flex min-h-7 min-w-0 items-center gap-1 rounded-full bg-chip px-2.5 py-1 text-xs text-chip-ink";

  return (
    <article className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-2xl bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSheet("move")}
            disabled={!canMove}
            aria-label={t("detail.moveLabel", { place: lot.location.name })}
            className="pressable flex min-h-9 min-w-0 items-center gap-1 rounded-full bg-chip px-3 text-left text-sm font-semibold"
          >
            <span className="break-words">{lot.location.name}</span>
            {canMove && <Icon name="chevronDown" size={16} className="text-ink-2" />}
          </button>
          <button
            type="button"
            onClick={() => setSheet("date")}
            aria-haspopup="dialog"
            aria-label={[t("detail.changeDate"), badge.caption, badge.label]
              .filter(Boolean)
              .join(" · ")}
            className="pressable flex min-h-9 items-center rounded-full"
          >
            <Pill badge={badge}>
              {badge.caption} {badge.label}
              <Icon name="pencil" size={14} />
            </Pill>
          </button>
        </div>

        <fieldset
          aria-label={t("detail.adjustQuantity", { name })}
          className="m-0 flex min-w-0 flex-col items-center gap-2 border-0 p-0"
        >
          <Stepper
            value={lot.units}
            min={0}
            max={lot.units + MAX_UNITS}
            fewer={t("add.fewer")}
            more={t("add.more")}
            onChange={(next) => {
              if (next < lot.units) act(lot, "decrease");
              else
                undoable(
                  addMoreCommand(lot, next - lot.units, lot.packSize ?? null),
                  t("detail.addedMore", { name, count: next - lot.units }),
                );
            }}
          />
          <span className="text-center text-xs text-ink-2">
            {t("detail.atLocation", { amount, place: lot.location.name })}
          </span>
        </fieldset>
        {!lot.counted && (
          <Segmented
            label={t("detail.levelLabel")}
            options={LEVELS.map((level) => ({
              value: level,
              label: (
                <>
                  <LevelBars level={level} />
                  {t(`levelShort.${level}`)}
                </>
              ),
            }))}
            value={lot.level}
            onChange={(level) => {
              if (level !== lot.level)
                undoable(
                  setLevelCommand(lot, level),
                  t("check.lessDone", { name, level: t(`level.${level}`).toLowerCase() }),
                );
            }}
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSheet("variant")}
            aria-label={t("variant.change")}
            className={`pressable ${tag}`}
          >
            {lot.variant && <span className="break-words">{lot.variant} ·</span>}
            <span className="shrink-0 font-semibold text-brand-ink">{t("variant.change")}</span>
          </button>
          {lot.openedOn ? (
            <span className={tag}>
              <Icon name="opened" size={14} />
              {t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })}
            </span>
          ) : (
            canOpen(lot) && (
              <span className={tag}>
                <Icon name="sealed" size={14} />
                {t("stock.sealed")}
              </span>
            )
          )}
          {lot.confirmedOn !== lot.addedOn && (
            <span className={tag}>
              <Icon name="check" size={14} />
              {t("detail.confirmed", { when: relativeDay(lot.confirmedOn, today, t, language) })}
            </span>
          )}
          <span className={tag}>
            {t("detail.added", { when: formatDayMonth(lot.addedOn, language) })}
          </span>
          {lot.addedBy && <Avatar member={lot.addedBy} size={28} />}
        </div>
        {lot.source && (
          <div className="flex items-center gap-2 text-xs text-ink-2">
            <Icon name={lot.source.source === "barcode" ? "barcode" : "receipt"} size={15} />
            <span className="min-w-0 flex-1 truncate">{source}</span>
            <button
              type="button"
              onClick={() => setSheet("fix")}
              className="min-h-11 max-w-[65%] break-words rounded-lg px-1 text-left font-semibold text-brand-ink"
            >
              {t("fix.notThis", { food: lotName(lot, null) })}
            </button>
          </div>
        )}
      </div>
      {children}
      <div className="grid grid-cols-2 gap-2 min-[390px]:grid-cols-4 min-[390px]:gap-1">
        <StockButton icon="check" label={t("actions.eaten")} onClick={() => act(lot, "eaten")} />
        <StockButton
          icon="bin"
          label={t("actions.discarded")}
          onClick={() => act(lot, "discarded")}
        />
        <StockButton
          icon="split"
          label={t("actions.move")}
          disabled={!canMove}
          onClick={() => setSheet("move")}
        />
        <StockButton
          icon="opened"
          label={lot.openedOn ? t("actions.isOpen") : t("actions.open")}
          disabled={!canOpen(lot)}
          onClick={() => act(lot, "open")}
        />
      </div>

      {sheet === "move" && <MoveSheet householdId={householdId} item={lot} onClose={close} />}
      {sheet === "variant" && <VariantSheet householdId={householdId} item={lot} onClose={close} />}
      {sheet === "fix" && lot.source && (
        <FixLotSheet
          householdId={householdId}
          item={{ ...lot, source: lot.source }}
          onClose={close}
        />
      )}
      {sheet === "date" && (
        <SetDateSheet
          name={`${name} · ${lot.location.name}`}
          current={lot}
          estimated={lot.estimated}
          units={lot.units}
          onClose={close}
          onSave={(choice) => {
            close();
            undoable(
              setExpiryCommand(lot, choice.expiresOn, choice.dateKind, { units: choice.units }),
              t("flows.setDate.saved", { name: partName(name, lot, choice.units) }),
            );
          }}
        />
      )}
    </article>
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
