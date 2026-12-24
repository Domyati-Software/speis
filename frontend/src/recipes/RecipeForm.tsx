import { useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { NewProduct, type NewProductAdd } from "../add/NewProduct";
import { creationCategories, creationCommands } from "../data/commands";
import { useCommands, useFoods, useHousehold } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { FoodChoice } from "../ui/model";
import { PrimaryButton } from "../ui/parts";
import { Stepper } from "../ui/Stepper";
import { useToast } from "../ui/toast";
import { IngredientEditor, useIngredientSearch } from "./IngredientEditor";
import {
  deleteRecipeCommand,
  draftChanged,
  type Recipe,
  type RecipeDraft,
  saveRecipeCommand,
} from "./model";
import { RoundButton } from "./parts";
import { RecipePot } from "./RecipePot";

type Intent = "add" | "save";

const EMPTY: RecipeDraft = { name: "", servings: 2, steps: "", ingredients: [] };

/** Name, portions, ingredients with amounts and staple switches, and free steps. */
export function RecipeForm({
  householdId,
  recipeId,
  recipe,
}: {
  householdId: string;
  recipeId: string;
  recipe: Recipe | null;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const { send } = useCommands(householdId);
  const locations = useHousehold(householdId).data?.locations ?? [];
  const [initial] = useState<RecipeDraft>(recipe ?? EMPTY);
  const [draft, setDraft] = useState(initial);
  const [pendingFoods, setPendingFoods] = useState<readonly NewProductAdd[]>([]);
  const catalog = useFoods(householdId).data;
  const [creating, setCreating] = useState<Intent | null>(null);
  const foods = [...pendingFoods.map((p) => p.food), ...(catalog ?? [])];
  const picker = useIngredientSearch(foods, draft.ingredients);
  const { search, pending, query, used } = picker;
  const stepsId = useId();
  const change = (patch: Partial<RecipeDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // Saving and deleting leave on purpose. Anything else that leaves an edited recipe asks first.
  const settled = useRef(false);
  const edited = query.trim() !== "" || draftChanged(draft, initial);
  const blocker = useBlocker({
    disabled: !edited,
    withResolver: true,
    shouldBlockFn: ({ current, next }) => !settled.current && current.pathname !== next.pathname,
  });
  const leave = () =>
    router.history.canGoBack()
      ? router.history.back()
      : void navigate({ to: "/h/$householdId/recipes", params: { householdId } });

  const finishSave = (finalDraft: RecipeDraft, entries: readonly NewProductAdd[]) => {
    const usedIds = new Set(finalDraft.ingredients.map((i) => i.foodId));
    const creates = entries.filter((entry) => usedIds.has(entry.food.id));
    send(...creationCommands(...creates), saveRecipeCommand(recipeId, finalDraft));
    settled.current = true;
    // Editing opens from the recipe. Replacing the editor would put that detail page in history twice.
    if (recipe && router.history.canGoBack()) return router.history.back();
    void navigate({
      to: "/h/$householdId/recipe/$recipeId",
      params: { householdId, recipeId },
      replace: true,
    });
  };

  const add = (food: FoodChoice, intent: Intent, entries = pendingFoods) => {
    const ingredient = { foodId: food.id, amount: pending.amount.trim(), staple: pending.staple };
    const next = used.has(food.id)
      ? draft
      : { ...draft, ingredients: [...draft.ingredients, ingredient] };
    if (intent === "save") return finishSave(next, entries);
    setPendingFoods(entries);
    setDraft(next);
    setCreating(null);
    picker.reset();
  };

  const commit = (intent: Intent) => {
    const selected = picker.options[picker.active];
    if (selected) add(selected, intent);
    else if (picker.canCreate) setCreating(intent);
    else if (intent === "save" && !query) finishSave(draft, pendingFoods);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (draft.name.trim()) commit("save");
  };

  const remove = () => {
    if (!recipe) return;
    send(deleteRecipeCommand(recipeId));
    settled.current = true;
    toast({
      message: t("recipes.edit.deleted", { name: recipe.name }),
      undo: () => send(saveRecipeCommand(recipeId, recipe)),
    });
    void navigate({ to: "/h/$householdId/recipes", params: { householdId }, replace: true });
  };

  return (
    <>
      <form
        onSubmit={save}
        className="page-enter relative mx-auto grid min-h-dvh max-w-xl auto-rows-min grid-cols-1 gap-6 bg-canvas px-4 pt-[max(8px,env(safe-area-inset-top))] pb-[calc(108px+env(safe-area-inset-bottom))] sm:px-6 lg:max-w-[960px] lg:grid-rows-[auto_auto_auto_auto_1fr] lg:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] lg:gap-x-10 lg:pt-8 lg:pb-12"
      >
        <header className="-mb-5 flex min-h-20 items-center gap-2.5 lg:col-span-2 lg:mb-0 lg:gap-4">
          <RoundButton label={t("recipes.edit.cancel")} icon="close" onClick={leave} />
          <h1 className="app-display text-[clamp(22px,7vw,32px)] text-brand-ink lg:text-[42px]">
            {recipe ? t("recipes.edit.title") : t("recipes.edit.titleNew")}
          </h1>
          {recipe ? (
            <button
              type="button"
              onClick={remove}
              title={t("recipes.edit.delete")}
              aria-label={t("recipes.edit.delete")}
              className="pressable ml-auto grid size-11 shrink-0 place-items-center rounded-full text-danger-ink hover:bg-danger/10"
            >
              <Icon name="bin" size={20} />
            </button>
          ) : (
            <RecipePot />
          )}
        </header>

        <div className="surface-group min-w-0 px-4">
          <label className="block cursor-text border-divider border-b pt-3.5 pb-3 text-sm font-bold text-ink-2 focus-within:border-focus focus-within:text-brand-ink">
            {t("recipes.edit.name")}
            <input
              value={draft.name}
              maxLength={80}
              required
              enterKeyHint="next"
              autoComplete="off"
              placeholder={t("recipes.edit.namePlaceholder")}
              onChange={(event) => change({ name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  search.current?.focus();
                }
              }}
              className="block h-10 w-full bg-transparent text-[20px] min-[375px]:text-[22px] font-extrabold tracking-tight text-ink truncate focus:text-clip outline-none placeholder:font-semibold placeholder:text-ink-2/75"
            />
          </label>
          <div className="flex min-h-[66px] items-center justify-between gap-1">
            <span className="flex items-center gap-2 text-base font-bold text-ink">
              <Icon name="people" className="text-brand-ink" />
              {t("recipes.edit.portions")}
            </span>
            <div className="rounded-full bg-brand-soft px-1 py-0.5 text-brand-ink">
              <Stepper
                value={draft.servings}
                onChange={(servings) => change({ servings })}
                fewer={t("recipes.cook.fewer")}
                more={t("recipes.cook.more")}
                label={t("recipes.edit.portions")}
                size="compact"
              />
            </div>
          </div>
        </div>

        <IngredientEditor
          householdId={householdId}
          ingredients={draft.ingredients}
          foods={foods}
          picker={picker}
          onChange={(ingredients) => change({ ingredients })}
          onPick={(food) => add(food, "add")}
          onCreate={() => setCreating("add")}
          onCommit={() => commit("add")}
        />

        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-1">
            <label htmlFor={stepsId} className="form-title max-[375px]:text-[19px]">
              {t("recipes.edit.steps")}
            </label>
            <span className="text-[13px] font-semibold text-ink-2">
              {t("recipes.edit.optional")}
            </span>
          </div>
          <textarea
            id={stepsId}
            value={draft.steps}
            maxLength={4000}
            rows={4}
            placeholder={t("recipes.edit.stepsPlaceholder")}
            onChange={(event) => change({ steps: event.target.value })}
            className="field-frame min-h-28 resize-y px-4 py-3 text-base font-semibold leading-relaxed text-ink outline-none placeholder:text-ink-2 lg:min-h-48"
          />
        </div>

        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 mx-auto w-full max-w-xl bg-gradient-to-t from-canvas from-70% to-transparent px-4 pt-6 pb-[max(20px,env(safe-area-inset-bottom))] sm:px-6 lg:sticky lg:top-4 lg:bottom-4 lg:self-start lg:p-0">
          <button
            type="submit"
            disabled={!draft.name.trim()}
            className="pressable action-primary pointer-events-auto w-full"
          >
            <Icon name="check" size={21} />
            {recipe ? t("recipes.edit.save") : t("recipes.edit.saveNew")}
          </button>
        </div>
      </form>
      {creating && (
        <NewProduct
          pendingCategories={creationCategories(pendingFoods)}
          householdId={householdId}
          barcode={null}
          initialName={query}
          locations={locations}
          backLabel={t("common.back")}
          submitLabel={t("flows.manual.createAndUse")}
          showDate={false}
          onBack={() => setCreating(null)}
          onPickExisting={(food) => add(food, creating)}
          onAdd={(product) => add(product.food, creating, [...pendingFoods, product])}
        />
      )}
      {blocker.status === "blocked" && (
        <Sheet label={t("recipes.edit.leave")} onClose={blocker.reset} history={false}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="sheet-title">{t("recipes.edit.leave")}</h2>
              <p className="m-0 mt-1 text-[15px] font-semibold leading-snug text-ink-2">
                {t("recipes.edit.leaveBody")}
              </p>
            </div>
            <button
              type="button"
              onClick={blocker.reset}
              aria-label={t("detail.close")}
              className="pressable -mr-1 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 pointer-hover:bg-chip"
            >
              <Icon name="close" size={20} />
            </button>
          </div>
          <div className="flex flex-col gap-2 pt-2">
            <PrimaryButton onClick={blocker.reset}>{t("recipes.edit.keepEditing")}</PrimaryButton>
            <button
              type="button"
              onClick={blocker.proceed}
              className="pressable action-compact inline-flex w-full items-center justify-center px-4 font-extrabold text-danger-ink"
            >
              {t("recipes.edit.discard")}
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}
