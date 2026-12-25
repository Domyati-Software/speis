import { expect, it } from "vitest";
import { foodChoice } from "../test/fixtures";
import { commitReceipt, receipt, receiptReview } from "./receipt";
import { recentAllocator } from "./recentAdds";

const add = {
  food_id: "milk",
  variant: null,
  units: 3,
  added_at: "2026-12-01T10:00:00Z",
  added_by: "Ben",
};

it("allocates only matching variants and food, once per review", () => {
  const take = recentAllocator([add]);
  expect(take("milk", "oat", 2).recent).toBeUndefined();
  expect(take("cream", null, 2).recent).toBeUndefined();
  expect(take("milk", null, 2)).toMatchObject({
    checked: false,
    quantity: 2,
    recent: { full: true, units: 2 },
  });
  expect(take("milk", null, 2)).toMatchObject({
    checked: true,
    quantity: 1,
    recent: { full: false, units: 1 },
  });
  expect(take("milk", null, 2).recent).toBeUndefined();
  expect(add.units).toBe(3);
});

it("attributes a combined match to the newest contributing addition", () => {
  const take = recentAllocator([
    add,
    { ...add, added_by: "Anna", added_at: "2026-12-01T09:00:00Z" },
  ]);
  expect(take("milk", null, 4).recent).toEqual({
    by: "Ben",
    at: add.added_at,
    units: 4,
    full: true,
  });
  expect(take("milk", null, 2).recent?.by).toBe("Anna");
});

it("commits only the remainder and restores the original units when rechecked", () => {
  const ctx = {
    locations: [{ id: "fridge", name: "Kühlschrank", kind: "fridge" as const }],
    today: "2026-12-01",
    newId: () => crypto.randomUUID(),
    now: () => add.added_at,
  };
  const milk = {
    text: "MILK",
    name: "MILK",
    units: 2,
    offered: { kind: "known" as const, foodId: "milk", variant: "MILK", units: 2 },
    match: { kind: "known" as const, food: foodChoice("milk"), variant: "MILK" },
  };
  const review = receiptReview(
    {
      items: [milk, milk],
      incomplete: null,
      store: "rewe",
      captureId: null,
      waitingId: null,
      recentAdds: [{ ...add, variant: "MILK" }],
    },
    ctx,
  );
  const added = (state: typeof review) =>
    commitReceipt(state, ctx).send.flatMap((cmd) => (cmd.type === "add" ? [cmd.units] : []));
  expect(added(review)).toEqual([1]);
  expect(added(receipt(review, { type: "toggle", index: 0 }, ctx))).toEqual([2, 1]);
});
