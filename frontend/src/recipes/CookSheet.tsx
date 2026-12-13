import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useCommands, useFoods, useHousehold } from "../data/queries";
import { Icon } from "../ui/Icon";
import { durationLabel, relativeDay, shortNames } from "../ui/model";
import { Tile, useLanguage, useToday } from "../ui/parts";
import { useToast } from "../ui/toast";
import {
  type CookChoice,
  cookCommands,
  defaultChoice,
  type IngredientMatch,
  leftoverDays,
  leftoverFood,
  type RecipeMatch,
} from "./model";
import { useIngredientName } from "./parts";

const CHOICES: readonly CookChoice[] = ["used_up", "some_left", "not_used"];

/** "What did you use?": one row per ingredient at home, and the leftovers for the fridge. */
export function CookSheet({
  match,
  householdId,
  onClose,
  onDone,
}: {
  match: RecipeMatch;
  householdId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const foods = useFoods(householdId).data ?? [];
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const rows = match.ingredients.filter((m) => m.status === "home");
  const [choices, setChoices] = useState<Record<string, CookChoice>>(() =>
    Object.fromEntries(rows.map((m) => [m.ingredient.foodId, defaultChoice(m)])),
  );
  const [keep, setKeep] = useState(true);
  const [portions, setPortions] = useState(Math.max(1, Math.ceil(match.recipe.servings / 2)));
  const fridge =
    household?.locations.find((l) => l.kind === "fridge") ?? household?.locations[0] ?? null;
  const existing = leftoverFood(match.recipe.name, foods);

  const done = () => {
    const commands = cookCommands(
      rows.map((m) => ({ match: m, choice: choices[m.ingredient.foodId] ?? "not_used" })),
      keep && fridge ? { name: match.recipe.name, portions, fridge, food: existing, today } : null,
    );
    send(...commands);
    const undoable = commands.filter((c) => c.type !== "create_food").reverse();
    toast({
      message: t("recipes.cook.cooked", { name: match.recipe.name }),
      undo:
        undoable.length > 0
          ? () => {
              for (const command of undoable) undo(command.id);
            }
          : undefined,
    });
    onDone();
  };

  return (
    <Sheet label={t("recipes.cook.title")} onClose={onClose}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="m-0 text-[21px] font-extrabold leading-[1.2]">
            {t("recipes.cook.title")}
          </h2>
          {rows.length > 0 && (
            <p className="m-0 mt-[3px] text-[13px] font-semibold text-ink-2">
              {t("recipes.cook.hint")}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("recipes.cook.close")}
          className="pressable -mr-1 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3"
        >
          <Icon name="close" size={20} />
        </button>
      </div>
      <div className="-mx-4 flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
        {rows.length === 0 ? (
          <p className="m-0 text-[15px] font-semibold text-ink-2">{t("recipes.cook.nothing")}</p>
        ) : (
          <div className="flex flex-col">
            {rows.map((m) => (
              <ChoiceRow
                key={m.ingredient.foodId}
                match={m}
                value={choices[m.ingredient.foodId] ?? "not_used"}
                onChange={(choice) =>
                  setChoices((all) => ({ ...all, [m.ingredient.foodId]: choice }))
                }
              />
            ))}
          </div>
        )}
        {fridge && (
          <div className="overflow-hidden rounded-2xl bg-card">
            <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5">
              <Tile
                short={shortNames(match.recipe.name)}
                icon={null}
                tile="peach"
                size="md"
                homemade
              />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-extrabold">
                  {t("recipes.cook.leftovers")}
                </span>
                <span className="block truncate text-[13px] font-semibold text-ink-2">
                  {t("recipes.cook.leftoversWhere", {
                    name: match.recipe.name,
                    place: fridge.name,
                    days: durationLabel(leftoverDays({ food: existing, fridge }), t),
                  })}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={keep}
                checked={keep}
                onChange={(event) => setKeep(event.target.checked)}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="relative h-8 w-[52px] shrink-0 rounded-2xl bg-bar-off transition-colors peer-checked:bg-brand peer-focus-visible:outline-2 peer-focus-visible:outline-brand [&>span]:left-[3px] peer-checked:[&>span]:left-[23px]"
              >
                <span className="absolute top-[3px] size-[26px] rounded-full bg-white transition-[left]" />
              </span>
            </label>
            {keep && (
              <div className="flex items-center gap-3 border-divider border-t px-3.5 pt-1.5 pb-2.5">
                <span className="flex-1 text-[15px] font-bold">
                  {t("recipes.cook.portionsLeft")}
                </span>
                <Stepper
                  value={portions}
                  onChange={setPortions}
                  fewer={t("recipes.cook.fewer")}
                  more={t("recipes.cook.more")}
                />
              </div>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={done}
        className="pressable flex min-h-14 shrink-0 items-center justify-center gap-2.5 rounded-[18px] bg-brand text-[17px] font-extrabold text-white"
      >
        <Icon name="check" size={22} />
        {t("recipes.cook.done")}
      </button>
    </Sheet>
  );
}

function ChoiceRow({
  match,
  value,
  onChange,
}: {
  match: IngredientMatch;
  value: CookChoice;
  onChange: (choice: CookChoice) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const ingredientName = useIngredientName();
  const lot = match.lot;
  const name = ingredientName(match);
  const meta = [
    match.ingredient.amount,
    lot && match.soon && lot.expiresOn
      ? `${t(`dateKind.${lot.dateKind}`)} ${relativeDay(lot.expiresOn, today, t, language)}`
      : lot?.location.name,
    lot?.openedOn ? t("recipes.cook.opened") : "",
  ].filter(Boolean);

  return (
    <div className="flex min-h-[50px] items-center gap-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-bold">{name}</span>
        <span className="mt-0.5 block truncate text-xs font-semibold text-ink-2">
          {meta.join(" · ")}
        </span>
      </span>
      <fieldset
        aria-label={name}
        className="m-0 inline-flex shrink-0 gap-0.5 rounded-xl border-0 bg-track p-[3px]"
      >
        {CHOICES.map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={value === choice}
            onClick={() => onChange(choice)}
            className={`min-h-[38px] whitespace-nowrap rounded-[9px] px-2 text-xs font-bold ${value === choice ? "bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]" : "text-ink-3"}`}
          >
            {t(`recipes.cook.${choice}`)}
          </button>
        ))}
      </fieldset>
    </div>
  );
}

export function Stepper({
  value,
  onChange,
  fewer,
  more,
  min = 1,
  max = 99,
  size = "default",
}: {
  value: number;
  onChange: (value: number) => void;
  fewer: string;
  more: string;
  min?: number;
  max?: number;
  size?: "default" | "compact" | "pill";
}) {
  const pill = size === "pill";
  const compact = size === "compact";
  const step = `pressable flex items-center justify-center disabled:opacity-40 ${pill ? "size-7 rounded-full text-ink-3" : compact ? "h-10 w-9 text-brand-ink" : "size-10 rounded-full border-[1.5px] border-line bg-card text-brand-ink"}`;
  return (
    <span
      className={`flex items-center ${pill ? "shrink-0 rounded-full bg-track p-0.5" : compact ? "gap-1" : "gap-3"}`}
    >
      <button
        type="button"
        aria-label={fewer}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className={step}
      >
        <Icon name="minus" size={pill ? 14 : 18} />
      </button>
      <span
        aria-live="polite"
        className={`text-center font-extrabold ${pill ? "min-w-6 text-xs tabular-nums" : compact ? "w-5 text-lg" : "w-7 text-xl"}`}
      >
        {value}
      </span>
      <button
        type="button"
        aria-label={more}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className={step}
      >
        <Icon name="plus" size={pill ? 14 : 18} />
      </button>
    </span>
  );
}
