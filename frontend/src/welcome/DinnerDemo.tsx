import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSISTANT_PROVIDERS } from "../ui/AssistantProviders";
import { Icon } from "../ui/Icon";
import { FoodIcon } from "../ui/parts";
import { StorageArt } from "../ui/StorageArt";
import type { Ingredients } from "./demoFoods";
import { type DemoList, type Question, questions } from "./useDemoList";

export function Assistant({
  active,
  ask,
  milk,
  parmesan,
  milkTimeLeft,
  ingredients,
}: {
  active: Question;
  ask: (question: Question) => void;
  milk: DemoList["milk"];
  parmesan: DemoList["parmesan"];
  milkTimeLeft: string;
  ingredients: Ingredients;
}) {
  const { t } = useTranslation();
  const onList = active === "list" || !!milk;
  const questionIcons = {
    dinner: "pot",
    stock: "fridgeCheck",
    list: parmesan ? "check" : "plus",
  } as const;
  const answers = {
    stock: milk
      ? t("landing.assistant.outOfMilk")
      : t("landing.assistant.stockAnswer", { time: milkTimeLeft }),
    list: t(parmesan === "you" ? "landing.assistant.packed" : "landing.assistant.listAnswer"),
  };
  return (
    <li className="story-step" id="assistant">
      <div className="story-copy">
        <span className="feature-label">
          <Icon name="sparkle" />
          {t("landing.assistant.when")}
        </span>
        <h3>
          {t("landing.assistant.title")} <em>{t("landing.assistant.accent")}</em>
        </h3>
        <p>{t("landing.assistant.body")}</p>
        <ul className="assistant-services">
          {ASSISTANT_PROVIDERS.map(({ id, name }) => (
            <li key={id}>
              <img
                src={`/assistant-icons/${id}.svg`}
                alt=""
                loading="lazy"
                width="22"
                height="22"
              />
              {name}
            </li>
          ))}
        </ul>
      </div>
      <div className="assistant-scene">
        <div className="assistant-chat">
          <div className="assistant-chat-head">
            <img src="/logo.svg" width="22" height="22" alt="" />
            {t("landing.assistant.mockConnected")}
          </div>
          <div aria-live="polite" aria-atomic="true">
            <div className="assistant-user">{t(`landing.assistant.${active}Question`)}</div>
            <div className="assistant-reply" key={active}>
              {active === "dinner" ? (
                <>
                  <div className="meal-match">
                    <img src="/landing/pasta.svg" alt="" width="90" height="90" loading="lazy" />
                    <div>
                      <small>
                        <Icon name="book" size={16} /> {t("landing.assistant.saved")}
                      </small>
                      <strong>{t("landing.recipe.dish")}</strong>
                    </div>
                  </div>
                  <div className="matched-food">
                    {ingredients.map(({ icon, name, remaining }) => (
                      <span key={icon}>
                        <FoodIcon name={icon} />
                        {remaining && <span className="sr-only">{name} </span>}
                        {remaining || name}
                      </span>
                    ))}
                    <span data-missing={!parmesan}>
                      <FoodIcon name="cheese" />
                      <span className="sr-only">{t("landing.recipe.cheese")} </span>
                      {t(parmesan ? "landing.assistant.listed" : "landing.assistant.missing")}
                    </span>
                  </div>
                  <a href="#recipes" className="demo-view">
                    {t("recipes.suggest.view")}
                    <Icon name="down" size={18} />
                  </a>
                </>
              ) : (
                <>
                  <div className="chat-action">
                    <div className="chat-transfer">
                      <FoodIcon name={active === "stock" ? "milk" : "cheese"} />
                      <Icon name="down" size={22} className="-rotate-90" />
                      {onList ? (
                        <img src="/landing/basket.svg" alt="" width="90" height="78" />
                      ) : (
                        <StorageArt kind="fridge" />
                      )}
                    </div>
                    {answers[active]}
                  </div>
                  {onList && (
                    <a href="#shopping-list" className="demo-view">
                      <Icon name="basket" size={19} />
                      {t("landing.recipe.view")}
                      <Icon name="chevronRight" size={18} />
                    </a>
                  )}
                </>
              )}
            </div>
          </div>
          <fieldset aria-label={t("landing.assistant.examples")}>
            {questions.map((question) => (
              <button
                type="button"
                key={question}
                aria-pressed={active === question}
                onClick={() => ask(question)}
              >
                <Icon name={questionIcons[question]} size={18} />
                {t(`landing.assistant.${question}Label`)}
                <span className="sr-only"> {t(`landing.assistant.${question}Question`)}</span>
              </button>
            ))}
          </fieldset>
        </div>
      </div>
    </li>
  );
}

export function RecipeDemo({
  ingredients,
  listed,
  toggleParmesan,
}: {
  ingredients: Ingredients;
  listed: boolean;
  toggleParmesan: () => void;
}) {
  const { t } = useTranslation();
  const cheese = t("landing.recipe.cheese");
  const [saved, setSaved] = useState(false);
  const [title, caption] = saved
    ? [t("landing.recipe.lunch"), t("landing.recipe.saved")]
    : listed
      ? [t("landing.recipe.readyTitle"), t("landing.recipe.readyBody")]
      : [t("landing.recipe.title"), t("landing.recipe.body")];
  return (
    <li className="story-step" id="recipes">
      <div className="story-copy">
        <span className="feature-label">
          <Icon name="book" />
          {t(saved ? "landing.recipe.later" : "landing.recipe.when")}
        </span>
        <h3>{title}</h3>
        <p>{caption}</p>
      </div>
      <div className="recipe-scene">
        <img src="/landing/pasta.svg" alt="" width="250" height="250" loading="lazy" />
        <div className="recipe-paper">
          <span className="feature-label">
            <Icon name={saved ? "fridgeCheck" : "pot"} />
            {t(saved ? "landing.kitchen.fridge" : "recipes.suggest.label")}
          </span>
          <h4>{t("landing.recipe.dish")}</h4>
          {saved ? (
            <div className="leftover-result" role="status">
              <div>
                <FoodIcon name="food-container" />
                <Icon name="down" className="-rotate-90" />
                <StorageArt kind="fridge" />
              </div>
              <strong>{t("landing.recipe.portion")}</strong>
              <span>
                <FoodIcon name="tomato" />
                <FoodIcon name="leafy-green" />
                <span className="sr-only">
                  {t("landing.demo.tomatoes")}, {t("landing.demo.spinach")}{" "}
                </span>
                {t("landing.recipe.used")}
                <Icon name="check" size={17} />
              </span>
            </div>
          ) : (
            <>
              <span>
                {t("recipes.detail.homeCount", {
                  have: ingredients.length,
                  count: ingredients.length + 1,
                })}
              </span>
              <ul>
                {ingredients.map(({ icon, name, remaining }) => (
                  <li key={icon}>
                    <FoodIcon name={icon} />
                    {name}
                    <small>{remaining}</small>
                    <Icon name="check" size={17} />
                  </li>
                ))}
                <li className="recipe-missing">
                  <FoodIcon name="cheese" />
                  {cheese}
                  <small>
                    {t(listed ? "landing.assistant.listed" : "landing.assistant.missing")}
                  </small>
                  <Icon name="basket" size={17} />
                </li>
              </ul>
              <button
                type="button"
                className={listed ? "recipe-undo" : "demo-add"}
                onClick={toggleParmesan}
              >
                <Icon name={listed ? "undo" : "plus"} size={18} />
                {listed ? t("common.undo") : t("recipes.detail.addOne", { name: cheese })}
              </button>
              <div role="status">
                {listed && (
                  <a href="#shopping-list" className="demo-view">
                    {t("landing.recipe.view")}
                    <Icon name="chevronRight" size={18} />
                  </a>
                )}
              </div>
            </>
          )}
          {listed && (
            <button
              type="button"
              className="demo-add save-portion"
              onClick={() => setSaved(!saved)}
            >
              <Icon name={saved ? "undo" : "fridgeCheck"} size={18} />
              {t(saved ? "landing.recipe.back" : "landing.recipe.save")}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
