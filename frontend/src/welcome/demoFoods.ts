import { useTranslation } from "react-i18next";
import { expiryTone } from "../ui/model";

// Fridge estimates before the household enters a date, in days from Saturday.
export const products = {
  milk: { icon: "milk", tile: "blue", cents: 149, estimate: 8, dates: [4, 7] },
  eggs: { icon: "egg", tile: "cream", cents: 299, estimate: 21, dates: [14, 18] },
  tomatoes: { icon: "tomato", tile: "red", cents: 199, estimate: 3 },
  spinach: { icon: "leafy-green", tile: "green", cents: 149, estimate: 5 },
} as const;

export const choices = ["milk", "eggs"] as const;
type Choice = (typeof choices)[number];
export type Scan = {
  product: Choice;
  days: (typeof products)[Choice]["dates"][number] | null;
} | null;

const daysSinceShop = 3;

export function useDemoFoods(scan: Scan) {
  const { t } = useTranslation();
  // Visitors can follow Maya's receipt without first trying the hero.
  const learned = scan?.days ? scan.product : "milk";
  const correctedDays = scan?.days ?? products.milk.dates[0];

  function food(id: keyof typeof products) {
    const { icon, tile, estimate, cents } = products[id];
    const matched = learned === id;
    const days = matched ? correctedDays : estimate;
    const left = days - daysSinceShop;
    return {
      id,
      icon,
      tile,
      estimate,
      cents,
      highlighted: "dates" in products[id] && (!scan || scan.product === id),
      matched,
      days,
      name: t(`landing.demo.${id}`),
      line: t(`landing.demo.${id}Line`),
      remaining: left === 0 ? t("badge.today") : t("badge.days", { count: left }),
      tone: expiryTone(left),
    };
  }

  const milk = food("milk");
  const tomatoes = food("tomatoes");
  const spinach = food("spinach");
  const pasta = { icon: "pasta", name: t("landing.kitchen.pasta"), remaining: "" } as const;
  const firstShop = [milk, food("eggs"), tomatoes];
  const receipt = [...firstShop, spinach];
  return {
    sample: scan?.days ? receipt : firstShop,
    receipt,
    milkTimeLeft: milk.remaining,
    ingredients: [tomatoes, spinach, pasta],
  };
}

export type Receipt = ReturnType<typeof useDemoFoods>["receipt"];
export type Ingredients = ReturnType<typeof useDemoFoods>["ingredients"];
