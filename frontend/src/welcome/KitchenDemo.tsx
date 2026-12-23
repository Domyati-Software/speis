import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { shortNames } from "../ui/model";
import { FoodIcon, Tile } from "../ui/parts";
import { StorageArt } from "../ui/StorageArt";
import type { Receipt } from "./demoFoods";
import type { DemoList } from "./useDemoList";

const places = ["fridge", "freezer", "pantry"] as const;

export function KitchenDemo({
  receipt,
  milk,
  toggleMilk,
}: {
  receipt: Receipt;
  milk: DemoList["milk"];
  toggleMilk: () => void;
}) {
  const { t } = useTranslation();
  const [place, setPlace] = useState<(typeof places)[number]>("fridge");
  const milkUsed = !!milk;
  const groceries = {
    fridge: receipt
      .filter(({ id }) => id !== "milk" || !milkUsed)
      .sort((a, b) => a.days - b.days)
      .map(({ icon, tile, name, remaining, tone }) => [icon, tile, name, remaining, tone] as const),
    freezer: [
      ["berries", "lilac", t("landing.kitchen.berries"), t("badge.weeks", { count: 3 })],
      ["broccoli", "green", t("landing.kitchen.broccoli"), t("badge.months", { count: 2 })],
      ["ice-cream-cone", "peach", t("landing.kitchen.iceCream"), t("badge.months", { count: 4 })],
    ],
    pantry: [
      ["garlic-outline", "cream", t("landing.kitchen.garlic"), t("badge.weeks", { count: 2 })],
      ["milk", "blue", t("landing.kitchen.oatMilk"), t("badge.months", { count: 3 })],
      ["pasta", "butter", t("landing.kitchen.pasta"), t("badge.months", { count: 8 })],
    ],
  } as const;

  return (
    <li className="story-step" id="problem">
      <div className="story-copy">
        <span className="feature-label">
          <Icon name="fridgeCheck" />
          {t("landing.kitchen.when")}
        </span>
        <h3>
          {t("landing.kitchen.title")} <em>{t("landing.kitchen.accent")}</em>
        </h3>
        <p>{t(milkUsed ? "landing.kitchen.empty" : "landing.kitchen.body")}</p>
      </div>
      <div className="kitchen-scene">
        <div className="kitchen-stock">
          <div className="kitchen-title">
            <img src="/homes/cottage.webp" alt="" width="40" height="40" loading="lazy" />
            {t("landing.kitchen.name")}
          </div>
          <fieldset className="storage-options" aria-label={t("landing.kitchen.demo")}>
            {places.map((kind) => (
              <button
                type="button"
                key={kind}
                aria-pressed={kind === place}
                onClick={() => setPlace(kind)}
              >
                <StorageArt kind={kind} />
                {t(`landing.kitchen.${kind}`)}
              </button>
            ))}
          </fieldset>
          <ul aria-label={t(`landing.kitchen.${place}`)} aria-live="polite" aria-atomic="true">
            {groceries[place].map(([icon, tile, name, date, tone]) => (
              <li key={icon}>
                <Tile icon={icon} tile={tile} size="md" short={shortNames(name)} />
                {name}
                <span className="expiry-label" data-tone={tone}>
                  {date}
                </span>
              </li>
            ))}
            {milkUsed && place === "fridge" && (
              <li>
                <a href="#shopping" className="restock-link">
                  <FoodIcon name="milk" />
                  <Icon name="down" size={17} className="-rotate-90" />
                  <Icon name="basket" />
                  {t("recipes.detail.addedOne", { name: t("landing.demo.milk") })}
                  <Icon name="chevronRight" />
                </a>
              </li>
            )}
          </ul>
          {place === "fridge" && (
            <div className="milk-check">
              <div className="rhythm-header">
                <Icon name="sparkle" size={18} />
                {t("landing.kitchen.usually")}
              </div>
              <div className="rhythm-days">
                {(["sat", "sun", "mon", "tue"] as const).map((day) => (
                  <span key={day}>
                    <span>
                      {day === "sat" && <FoodIcon name="milk" />}
                      {day === "tue" && (milkUsed ? <Icon name="basket" /> : "?")}
                    </span>
                    {t(`landing.kitchen.${day}`)}
                  </span>
                ))}
              </div>
              <div className="milk-action">
                <span role="status">
                  {milk === "you"
                    ? t("landing.shopping.packed")
                    : milkUsed
                      ? t("landing.hero.autoAdded")
                      : t("landing.kitchen.stillMilk")}
                </span>
                <button type="button" onClick={toggleMilk}>
                  <Icon name={milkUsed ? "undo" : "check"} size={17} />
                  {t(milkUsed ? "common.undo" : "landing.hero.useMilk")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function ShoppingDemo({
  items,
  pack,
}: {
  items: DemoList;
  pack: (id: keyof DemoList, checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const [skipped, setSkipped] = useState(false);
  const groceries = [
    ["milk", "milk", "blue", t("landing.demo.milk"), t("landing.shopping.minimum")],
    ["apples", "apple", "red", t("landing.shopping.apples"), t("landing.shopping.needed")],
    ["bread", "bread-loaf", "cream", t("landing.shopping.bread"), t("landing.shopping.needed")],
    ["basil", "sprout", "green", t("landing.shopping.basil"), t("landing.shopping.justAdded")],
    ["parmesan", "cheese", "butter", t("landing.recipe.cheese"), t("landing.shopping.recipeItem")],
  ] as const;
  const list = groceries.filter(([id]) => items[id]);
  const packed = list.filter(([id]) => items[id] !== "needed");

  return (
    <li className="story-step" id="shopping">
      <div className="story-copy">
        <span className="feature-label">
          <Icon name="basket" />
          {t("landing.shopping.when")}
        </span>
        <h3>{t("landing.shopping.title")}</h3>
        <p>{t(items.milk ? "landing.shopping.restocked" : "landing.shopping.body")}</p>
      </div>
      <div className="shopping-scene">
        <div className="shopping-preview" id="shopping-list">
          <strong>
            <span />
            {t("landing.shopping.mockStatus")}
          </strong>
          <ul aria-label={t("landing.nav.shopping")}>
            {list.map(([id, icon, tile, name, status]) => {
              const pickedBy = items[id];
              const checked = pickedBy !== "needed";
              return (
                <li key={id}>
                  <label>
                    <Tile icon={icon} tile={tile} size="md" short={shortNames(name)} />
                    <span>
                      <b>{name}</b>
                      <small>
                        {checked
                          ? t(
                              pickedBy === "maya"
                                ? "landing.shopping.maya"
                                : "landing.shopping.packed",
                            )
                          : status}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={name}
                      onChange={(event) => pack(id, event.target.checked)}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="shopping-progress" role="status">
            <progress
              value={packed.length}
              max={list.length}
              aria-label={t("landing.nav.shopping")}
            />
            {t("landing.shopping.progress", { have: packed.length, count: list.length })}
          </div>
        </div>
        <div className="grocery-bag" aria-hidden="true">
          {packed.map(([id, icon]) => (
            <span key={id}>
              <FoodIcon name={icon} />
            </span>
          ))}
          <div>
            <img src="/logo.svg" alt="" width="44" height="44" />
          </div>
        </div>
        <div className="shopping-aware-note">
          <FoodIcon name="plant-milk" />
          <div aria-live="polite">
            <strong>{t(skipped ? "landing.shopping.mockSaved" : "landing.kitchen.oatMilk")}</strong>
            <span>{t("landing.shopping.mockAtHome")}</span>
          </div>
          <button type="button" onClick={() => setSkipped(!skipped)}>
            {t(skipped ? "common.undo" : "landing.shopping.skip")}
          </button>
        </div>
        <a href="#assistant" className="story-next">
          {t("landing.shopping.ask")} <Icon name="down" size={18} />
        </a>
      </div>
    </li>
  );
}
