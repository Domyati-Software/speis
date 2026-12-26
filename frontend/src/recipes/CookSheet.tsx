import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useCommands, useFoods, useHousehold, useSpeis } from "../data/queries";
import { Icon } from "../ui/Icon";
import { nameIn } from "../ui/messageName";
import { addDays, formatDayMonth, relativeDay, shortNames } from "../ui/model";
import { Segmented, Tile, useLanguage, useToday } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { Stepper } from "../ui/Stepper";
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
  /** Leaves for another page. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  const household = useHousehold(householdId).data;
  const foods = useFoods(householdId).data ?? [];
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const rows = match.ingredients.filter((m) => m.status === "home");
  const [initialChoices] = useState<Record<string, CookChoice>>(() =>
    Object.fromEntries(rows.map((m) => [m.ingredient.foodId, defaultChoice(m)])),
  );
  const [choices, setChoices] = useState(initialChoices);
  const defaultPortions = Math.max(1, Math.ceil(match.recipe.servings / 2));
  const [keep, setKeep] = useState(true);
  const [portions, setPortions] = useState(defaultPortions);
  const { sync } = useSpeis();
  const waiting = useSyncExternalStore(sync.subscribe, sync.entries);
  const [booked, setBooked] = useState<readonly string[]>([]);
  // The sheet stays until the next page is there, and a second press would book the food again.
  // Undone or refused, there is something to cook again. The server can refuse an undo too, so an
  // undo counts once it has answered.
  const cooked =
    booked.some(sync.stands) ||
    waiting.some(({ command }) => command.type === "undo" && booked.includes(command.event_id));
  const changed =
    !keep ||
    portions !== defaultPortions ||
    rows.some((m) => choices[m.ingredient.foodId] !== initialChoices[m.ingredient.foodId]);
  const fridge =
    household?.locations.find((l) => l.kind === "fridge") ?? household?.locations[0] ?? null;
  const existing = leftoverFood(match.recipe.name, foods);

  const done = () => {
    if (cooked) return;
    const commands = cookCommands(
      rows.map((m) => ({ match: m, choice: choices[m.ingredient.foodId] ?? "not_used" })),
      keep && fridge ? { name: match.recipe.name, portions, fridge, food: existing, today } : null,
    );
    send(...commands);
    const undoable = commands.filter((c) => c.type !== "create_food").reverse();
    setBooked(undoable.map((c) => c.id));
    toast({
      forNextPage: true,
      message: t("recipes.cook.cooked", { name: nameIn(match.recipe.name) }),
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
    <Sheet
      title={t("recipes.cook.title")}
      subtitle={rows.length > 0 && t("recipes.cook.hint")}
      onClose={onClose}
      toasts
      guarded={changed}
    >
      <div className="-mx-4 flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
        {rows.length === 0 ? (
          <p className="m-0 text-control font-semibold text-ink-2">{t("recipes.cook.nothing")}</p>
        ) : (
          <div className="flex flex-col divide-y divide-divider surface-group px-3">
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
          <div className="surface-group shrink-0 overflow-hidden">
            <label className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5">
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
                <span className="block truncate text-note font-semibold text-ink-2">
                  {match.recipe.name}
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
                className="relative h-8 w-[52px] shrink-0 rounded-full bg-bar-off transition-colors duration-150 motion-reduce:duration-0 peer-checked:bg-brand peer-focus-visible:outline-2 peer-focus-visible:outline-focus peer-checked:[&>span]:translate-x-5"
              >
                <span className="absolute top-[3px] left-[3px] size-[26px] rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:duration-0" />
              </span>
              <span className="w-full text-note font-semibold text-ink-2 [overflow-wrap:anywhere]">
                {t("recipes.cook.leftoversWhere", {
                  place: fridge.name,
                  date: formatDayMonth(
                    addDays(today, leftoverDays({ food: existing, fridge })),
                    language,
                  ),
                })}
              </span>
            </label>
            {keep && (
              <div className="flex items-center gap-3 border-divider border-t px-3.5 pt-1.5 pb-2.5">
                <span className="flex-1 text-control font-bold">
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
        // Not `disabled`, which would drop the focus.
        aria-disabled={cooked}
        onClick={done}
        className={`${cooked ? "" : "pressable"} action-primary shrink-0`}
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
    lot?.location.name,
    lot?.expiresOn
      ? `${t(`dateKind.${lot.dateKind}`)} ${relativeDay(lot.expiresOn, today, t, language)}`
      : "",
    lot?.openedOn ? t("recipes.cook.opened") : "",
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-1.5 py-2.5 sm:min-h-[50px] sm:flex-row sm:items-center sm:gap-2">
      <span className="[overflow-wrap:anywhere] sm:flex-1">
        <span className="block text-control font-bold">{name}</span>
        <span className="mt-0.5 block text-xs font-semibold text-ink-2">{meta.join(" · ")}</span>
      </span>
      <div className="shrink-0">
        <Segmented
          label={name}
          value={value}
          options={CHOICES.map((choice) => ({ value: choice, label: t(`recipes.cook.${choice}`) }))}
          onChange={onChange}
        />
      </div>
    </div>
  );
}
