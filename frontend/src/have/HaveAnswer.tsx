import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { confirmCommand, shoppingAddCommand, takeOutCommand } from "../data/commands";
import { useCommands, useHistory, useRecipes, useShopping, useStock } from "../data/queries";
import { Icon } from "../ui/Icon";
import {
  daysBetween,
  durationLabel,
  type FoodChoice,
  type IsoDate,
  isOnShoppingList,
  relativeDay,
  type StockItem,
} from "../ui/model";
import {
  LevelBars,
  Pill,
  SectionTitle,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useName,
  useToday,
} from "../ui/parts";
import { countLabel } from "../ui/StockCard";
import { useToast, useUndoable } from "../ui/toast";
import { answerFor } from "./answer";

/** The yes, no or unsure card for one food, and other matching foods. */
export function HaveAnswer({
  householdId,
  query,
  food,
  also,
  onAct,
}: {
  householdId: string;
  query: string;
  food: FoodChoice | null;
  also: readonly FoodChoice[];
  onAct: () => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const stock = useStock(householdId).data ?? [];
  if (!food) return <Unknown householdId={householdId} query={query.trim()} />;
  const answer = answerFor(food, stock, today);

  return (
    <>
      {answer.kind === "yes" && <Yes householdId={householdId} food={food} lots={answer.lots} />}
      {answer.kind === "unsure" && (
        <Unsure
          householdId={householdId}
          food={food}
          lots={answer.lots}
          confirmedOn={answer.confirmedOn}
          onAct={onAct}
        />
      )}
      {answer.kind === "no" && <No householdId={householdId} food={food} onAct={onAct} />}
      {also.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle>{t("recipes.have.also")}</SectionTitle>
          <div className="overflow-hidden rounded-2xl bg-card">
            {also.map((other) => (
              <AlsoRow key={other.id} householdId={householdId} food={other} stock={stock} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

const foodLink = (householdId: string, foodId: string) =>
  ({ to: "/h/$householdId/food/$foodId", params: { householdId, foodId } }) as const;

function Circle({ kind }: { kind: "yes" | "no" | "unsure" }) {
  const style = {
    yes: "bg-brand text-white",
    no: "border-2 border-ink-2 text-ink-3",
    unsure: "bg-amber-fill text-amber-fill-ink",
  }[kind];
  const icon = { yes: "check", no: "close", unsure: "question" } as const;
  return (
    <span
      aria-hidden="true"
      className={`flex size-12 shrink-0 items-center justify-center rounded-full ${style}`}
    >
      <Icon name={icon[kind]} size={26} strokeWidth={kind === "yes" ? 2.6 : 2} />
    </span>
  );
}

function Heading({ title, sub, className }: { title: string; sub: string; className?: string }) {
  return (
    <div className="min-w-0">
      <h1
        className={`m-0 break-words text-[26px] font-extrabold leading-[1.15] ${className ?? ""}`}
      >
        {title}
      </h1>
      <div className="text-sm font-semibold text-ink-2">{sub}</div>
    </div>
  );
}

function LocationChip({ name }: { name: string }) {
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-chip px-2 py-0.5 text-xs font-bold text-chip-ink">
      {name}
    </span>
  );
}

function Yes({
  householdId,
  food,
  lots,
}: {
  householdId: string;
  food: FoodChoice;
  lots: StockItem[];
}) {
  const { t } = useTranslation();
  const name = useName();
  const badge = useBadge();
  const language = useLanguage();
  const today = useToday();
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  return (
    <section className="flex flex-col gap-2.5 rounded-[20px] border-2 border-brand bg-card px-4 pt-4 pb-1.5">
      <div className="flex items-center gap-3">
        <Circle kind="yes" />
        <Heading
          title={t("recipes.have.yes", { count: units, name: name(food.names) })}
          sub={t("recipes.have.batches", { count: lots.length })}
        />
      </div>
      <div>
        {lots.map((lot, index) => (
          <Link
            key={lot.id}
            {...foodLink(householdId, food.id)}
            className="flex min-h-14 items-center gap-2.5 border-divider border-t py-1.5 text-ink no-underline"
          >
            <LocationChip name={lot.location.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-extrabold">
                {lot.variant && `${lot.variant} · `}
                {lot.counted ? countLabel(t, lot) : t("recipes.have.left", { count: lot.units })}
                {index === 0 && lots.length > 1 && ` · ${t("recipes.have.older")}`}
              </span>
              <span className="mt-0.5 block truncate text-xs font-semibold text-ink-2">
                {t("recipes.have.confirmed", {
                  when: relativeDay(lot.confirmedOn, today, t, language),
                })}
              </span>
            </span>
            <Pill badge={badge(lot)} />
          </Link>
        ))}
      </div>
    </section>
  );
}

function Unsure({
  householdId,
  food,
  lots,
  confirmedOn,
  onAct,
}: {
  householdId: string;
  food: FoodChoice;
  lots: StockItem[];
  confirmedOn: IsoDate;
  onAct: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const badge = useBadge();
  const today = useToday();
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const first = lots[0];
  if (!first) return null;
  const label = lotName(first, first.variant);

  const still = () => {
    onAct();
    send(...lots.map(confirmCommand));
  };
  const gone = () => {
    onAct();
    const commands = lots.map((lot) => takeOutCommand(lot, "eaten", lot.units));
    send(...commands);
    toast({
      message: t("recipes.have.goneDone", { name: label }),
      undo: () => {
        for (const command of [...commands].reverse()) undo(command.id);
      },
    });
  };

  return (
    <>
      <section className="flex flex-col gap-3.5 rounded-[20px] border-2 border-[#d9a441] bg-[#fbf0d9] p-4 dark:border-[#8a6a2a] dark:bg-[#2e2716]">
        <div className="flex items-center gap-3">
          <Circle kind="unsure" />
          <Heading
            title={t("recipes.have.probably")}
            sub={t("recipes.have.notConfirmed", {
              duration: durationLabel(daysBetween(confirmedOn, today), t),
            })}
            className="text-[#3d2a05] dark:text-[#f0c27a]"
          />
        </div>
        <Link
          {...foodLink(householdId, food.id)}
          className="flex items-center gap-3 rounded-[14px] border-[1.5px] border-dashed border-[#b99a55] bg-white/55 px-3 py-2 text-ink no-underline dark:bg-black/20"
        >
          <span className="opacity-75">
            <Tile
              short={first.short}
              icon={first.icon}
              variant={first.variant}
              tile={first.tile}
              size="md"
              homemade={first.homemade}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-bold text-ink-2">{label}</span>
            <span className="mt-0.5 flex items-center gap-2 whitespace-nowrap text-xs font-semibold text-ink-2">
              <LocationChip name={first.location.name} />
              {first.counted ? countLabel(t, first) : <LevelBars level={first.level} />}
            </span>
          </span>
          <Pill badge={badge(first)} />
        </Link>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={still}
            className="pressable flex min-h-14 flex-1 items-center justify-center gap-2 rounded-[18px] bg-brand text-[17px] font-extrabold text-white"
          >
            <Icon name="check" size={20} />
            {t("recipes.have.still")}
          </button>
          <button
            type="button"
            onClick={gone}
            className="pressable flex min-h-14 flex-1 items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card text-base font-extrabold text-ink"
          >
            {t("recipes.have.gone")}
          </button>
        </div>
      </section>
      <p className="mx-1 my-0 text-[13px] font-semibold text-ink-2">{t("recipes.have.certain")}</p>
    </>
  );
}

function No({
  householdId,
  food,
  onAct,
}: {
  householdId: string;
  food: FoodChoice;
  onAct: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const language = useLanguage();
  const today = useToday();
  const history = useHistory(householdId, food.id).data;
  const shopping = useShopping(householdId).data;
  const recipes = useRecipes(householdId).data ?? [];
  const undoable = useUndoable(householdId);
  const label = name(food.names);
  const listed = isOnShoppingList(shopping, food.id);
  const last = history?.find((entry) => entry.kind === "used_up" || entry.kind === "discarded");
  const usedIn = recipes.filter((r) =>
    r.ingredients.some((i) => i.foodId === food.id && !i.staple),
  );
  const sub = last
    ? t("recipes.have.lastHad", {
        when: relativeDay(last.on, today, t, language),
        how: t(`recipes.have.how.${last.kind as "used_up" | "discarded"}`),
      })
    : history
      ? t("recipes.have.neverHad")
      : "\u00a0";

  return (
    <section className="flex flex-col gap-3.5 rounded-[20px] border-2 border-bar-off p-4">
      <Link
        {...foodLink(householdId, food.id)}
        onClick={onAct}
        className="flex items-center gap-3 text-ink no-underline"
      >
        <Circle kind="no" />
        <Heading title={t("recipes.have.no", { name: label })} sub={sub} />
      </Link>
      {listed ? (
        <Link
          to="/h/$householdId/shopping"
          params={{ householdId }}
          className="pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] border-[1.5px] border-line bg-card text-base font-extrabold text-brand-ink no-underline"
        >
          <Icon name="check" size={20} />
          {t("recipes.have.onList")}
        </Link>
      ) : (
        <button
          type="button"
          onClick={() => {
            onAct();
            undoable(
              shoppingAddCommand({ food_id: food.id }),
              t("recipes.detail.addedOne", { name: label }),
            );
          }}
          className="pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] bg-brand text-[17px] font-extrabold text-white"
        >
          <Icon name="basket" size={20} />
          {t("recipes.have.addToList")}
        </button>
      )}
      <Link
        {...foodLink(householdId, food.id)}
        onClick={onAct}
        className="flex min-h-11 items-center justify-between gap-2 border-line border-t pt-1.5 text-[15px] font-extrabold text-brand-ink no-underline"
      >
        <span>{t("detail.openFood")}</span>
        <Icon name="chevronRight" size={18} />
      </Link>
      {usedIn.length > 0 && (
        <div className="flex min-h-11 flex-wrap items-center gap-x-2 border-line border-t pt-1.5 text-[15px] font-bold">
          <span>{t("recipes.have.usedIn")}</span>
          {usedIn.map((recipe) => (
            <Link
              key={recipe.id}
              to="/h/$householdId/recipe/$recipeId"
              params={{ householdId, recipeId: recipe.id }}
              className="inline-flex min-h-11 items-center font-extrabold text-brand-ink no-underline"
            >
              {recipe.name}
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function Unknown({ householdId, query }: { householdId: string; query: string }) {
  const { t } = useTranslation();
  const shopping = useShopping(householdId).data;
  const undoable = useUndoable(householdId);
  const listed = (shopping ?? []).some(
    (entry) =>
      !entry.checked &&
      entry.foodId === null &&
      entry.name.trim().toLowerCase() === query.trim().toLowerCase(),
  );
  return (
    <section className="flex flex-col gap-3.5 rounded-[20px] border-2 border-bar-off p-4">
      <p className="m-0 text-base font-bold">{t("recipes.have.unknown", { query })}</p>
      {listed ? (
        <Link
          to="/h/$householdId/shopping"
          params={{ householdId }}
          className="pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] border-[1.5px] border-line bg-card text-base font-extrabold text-brand-ink no-underline"
        >
          <Icon name="check" size={20} />
          {t("recipes.have.onList")}
        </Link>
      ) : (
        <button
          type="button"
          onClick={() =>
            undoable(
              shoppingAddCommand({ text: query }),
              t("recipes.detail.addedOne", { name: query }),
            )
          }
          className="pressable flex min-h-14 items-center justify-center gap-2.5 rounded-[18px] bg-brand px-4 text-base font-extrabold text-white"
        >
          <Icon name="basket" size={20} />
          {t("recipes.have.addText", { query })}
        </button>
      )}
    </section>
  );
}

function AlsoRow({
  householdId,
  food,
  stock,
}: {
  householdId: string;
  food: FoodChoice;
  stock: readonly StockItem[];
}) {
  const { t } = useTranslation();
  const name = useName();
  const lotName = useLotName();
  const badge = useBadge();
  const lot = stock.find((item) => item.foodId === food.id);
  if (!lot) {
    return (
      <Link
        {...foodLink(householdId, food.id)}
        className="flex min-h-14 items-center gap-3 border-divider border-t px-3.5 py-2 text-ink no-underline first:border-t-0"
      >
        <Tile
          short={food.short}
          icon={food.icon}
          tile={food.tile}
          size="md"
          homemade={food.homemade}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-bold">{name(food.names)}</span>
          <span className="mt-0.5 block text-xs font-semibold text-ink-2">
            {t("detail.noneLeft")}
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="text-ink-2" />
      </Link>
    );
  }
  return (
    <Link
      {...foodLink(householdId, food.id)}
      className="flex min-h-14 items-center gap-3 border-divider border-t px-3.5 py-2 text-ink no-underline first:border-t-0"
    >
      <Tile
        short={food.short}
        icon={food.icon}
        variant={lot.variant}
        tile={food.tile}
        size="md"
        homemade={food.homemade}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-bold">{lotName(lot, lot.variant)}</span>
        <span className="mt-0.5 flex items-center gap-2 text-xs font-semibold text-ink-2">
          <LocationChip name={lot.location.name} />
          {lot.counted ? countLabel(t, lot) : <LevelBars level={lot.level} />}
        </span>
      </span>
      <Pill badge={badge(lot)} />
    </Link>
  );
}
