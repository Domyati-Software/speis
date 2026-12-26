import { useState } from "react";

export type InventoryView = "list" | "pictures";

const KEY = "speis.inventory.view";

function read(): InventoryView {
  try {
    return localStorage.getItem(KEY) === "pictures" ? "pictures" : "list";
  } catch {
    return "list";
  }
}

/** How Inventory draws its food, remembered on this device: two people who share a household can
 * each look at it their own way. */
export function useInventoryView(): [InventoryView, (view: InventoryView) => void] {
  const [view, setView] = useState(read);
  const choose = (next: InventoryView) => {
    setView(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Without storage the next visit starts with the list again, which is harmless.
    }
  };
  return [view, choose];
}
