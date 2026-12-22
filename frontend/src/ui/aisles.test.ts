import { afterEach, expect, it, vi } from "vitest";
import { reconcile } from "../data/live";
import { aisles, orderedKeys, readOrder, saveOrder } from "./aisles";
import { anchorDelta, changes, duringInteraction } from "./LiveShopping";
import type { ShoppingItem } from "./model";

function row(id: string, foodId: string | null = id): ShoppingItem {
  return {
    id,
    name: id,
    foodId,
    checked: false,
    units: 1,
    claimedBy: null,
    addedBy: null,
    source: "manual",
    variant: null,
    text: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("groups open rows in aisle order, keeping entry order and unmatched items last", () => {
  const foods = new Map([
    ["milk", { category: "dairy" }],
    ["pear", { category: "fruit" }],
    ["apple", { category: "fruit" }],
  ]);
  const items = [
    row("milk"),
    row("pear"),
    row("tape", null),
    row("apple"),
    row("unknown"),
    { ...row("bread"), checked: true },
  ];
  expect(
    aisles(items, foods, ["fruit", "bakery", "dairy"]).map(([key, rows]) => [
      key,
      rows.map((r) => r.id),
    ]),
  ).toEqual([
    ["fruit", ["pear", "apple"]],
    ["dairy", ["milk"]],
    ["", ["tape", "unknown"]],
  ]);
});
it("stores per home and ignores deleted or repeated keys while appending new categories", () => {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (k: string, v: string) => map.set(k, v),
    getItem: (k: string) => map.get(k),
  });
  saveOrder("home", ["milk", "deleted", "milk", "fruit"]);
  expect(readOrder("elsewhere")).toEqual([]);
  expect(orderedKeys(["fruit", "milk", "bakery"], readOrder("home"))).toEqual([
    "milk",
    "fruit",
    "bakery",
  ]);
  map.set("speis.aisles.home", "{");
  expect(readOrder("home")).toEqual([]);
});
it("coalesces a burst while a snapshot is in flight without losing the trailing read", async () => {
  const read = vi.fn(() => Promise.resolve());
  const update = reconcile(read);
  const first = update();
  void update();
  void update();
  expect(read).toHaveBeenCalledTimes(1);
  await first;
  expect(read).toHaveBeenCalledTimes(2);
});
it("holds structural changes but updates units and claims and ignores equivalent snapshots", () => {
  const before = [row("milk"), row("bread")];
  const latest: ShoppingItem[] = [
    row("pear"),
    {
      ...row("milk"),
      units: 3,
      claimedBy: {
        id: "a",
        name: "Anna",
        initial: "A",
        isYou: false,
        role: "member",
        hue: "green",
      },
    },
  ];
  const held = duringInteraction(before, latest);
  expect(held).toEqual([latest[1], before[1]]);
  expect(changes(held, structuredClone(held))).toEqual([]);
  expect(changes(held, latest).map((c) => c.item.id)).toEqual(["pear", "bread"]);
});
it("anchors the first surviving visible row by pixel offset", () => {
  const before = [
    { id: "milk", top: -10 },
    { id: "pear", top: 54.5 },
    { id: "bread", top: 130 },
  ];
  expect(
    anchorDelta(before, [
      { id: "new", top: 30 },
      { id: "pear", top: 102 },
      { id: "bread", top: 200 },
    ]),
  ).toBe(47.5);
  expect(anchorDelta(before, [])).toBe(0);
});
