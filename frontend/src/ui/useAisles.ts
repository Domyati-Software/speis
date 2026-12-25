import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories, useFoodMap } from "../data/queries";
import { aisles, orderedKeys, readOrder, saveOrder } from "./aisles";
import type { ShoppingItem } from "./model";
import { useName } from "./parts";

export type Aisle = {
  key: string;
  /** Null for the one section of a list that is not grouped. */
  title: string | null;
  rows: ShoppingItem[];
};

/** How this person reads the list: by aisle in their own order, or as one section. */
export function useAisles(householdId: string, preference: string) {
  const { t } = useTranslation();
  const name = useName();
  const foods = useFoodMap(householdId);
  const names = new Map((useCategories(householdId) ?? []).map((c) => [c.key, name(c.name)]));
  const [saved, setSaved] = useState(() => readOrder(householdId));
  const [grouped, setGrouped] = useState(() => {
    try {
      return localStorage.getItem(preference) !== "false";
    } catch {
      return true;
    }
  });
  const order = orderedKeys([...names.keys()], saved);
  return {
    names,
    grouped,
    toggleGrouped: () => {
      setGrouped(!grouped);
      try {
        localStorage.setItem(preference, String(!grouped));
      } catch {
        /* Keep the current view when storage is disabled. */
      }
    },
    split: (rows: ShoppingItem[]): Aisle[] => {
      if (!grouped) return rows.length > 0 ? [{ key: "all", title: null, rows }] : [];
      return aisles(rows, foods, order).map(([key, rows]) => ({
        key,
        title: names.get(key) ?? t("shopping.other"),
        rows,
      }));
    },
    /** Takes the aisles on screen in their new order. The absent ones keep their slots. */
    reorder: (visible: string[]) => {
      let index = 0;
      const keys = order.map((key) => (visible.includes(key) ? (visible[index++] ?? key) : key));
      setSaved(keys);
      saveOrder(householdId, keys);
    },
  };
}
