import { describe, expect, it } from "vitest";
import { firstUnusedHomeIcon, nextHouseholdId, targetTabPath } from "./HomeBubble";
import { HOME_ICONS } from "./model";

describe("nextHouseholdId", () => {
  const homes = [{ id: "h1" }, { id: "h2" }, { id: "h3" }];

  it("returns null when there is fewer than two households", () => {
    expect(nextHouseholdId([], "h1", "next")).toBeNull();
    expect(nextHouseholdId([{ id: "h1" }], "h1", "next")).toBeNull();
    expect(nextHouseholdId([{ id: "h1" }], "h1", "prev")).toBeNull();
  });

  it("wraps forward and backward through households", () => {
    expect(nextHouseholdId(homes, "h1", "next")).toBe("h2");
    expect(nextHouseholdId(homes, "h3", "next")).toBe("h1");
    expect(nextHouseholdId(homes, "h1", "prev")).toBe("h3");
    expect(nextHouseholdId(homes, "h2", "prev")).toBe("h1");
  });

  it("returns null when currentId is unknown", () => {
    expect(nextHouseholdId(homes, "missing", "next")).toBeNull();
  });
});

describe("targetTabPath", () => {
  it("preserves top-level tab routes across households", () => {
    expect(targetTabPath("/h/h1/inventory", "h2")).toBe("/h/h2/inventory");
    expect(targetTabPath("/h/h1/shopping", "h2")).toBe("/h/h2/shopping");
    expect(targetTabPath("/h/h1/recipes", "h2")).toBe("/h/h2/recipes");
    expect(targetTabPath("/h/h1/settings", "h2")).toBe("/h/h2/settings");
    expect(targetTabPath("/h/h1", "h2")).toBe("/h/h2");
  });

  it("resets item-specific detail routes to the next household root", () => {
    expect(targetTabPath("/h/h1/food/milk-123", "h2")).toBe("/h/h2");
    expect(targetTabPath("/h/h1/recipe/abc", "h2")).toBe("/h/h2");
    expect(targetTabPath("/h/h1/settings/households", "h2")).toBe("/h/h2");
  });
});

describe("firstUnusedHomeIcon", () => {
  it("picks the first unused icon and falls back to cottage", () => {
    expect(firstUnusedHomeIcon(["cottage"])).toBe("apartment");
    expect(firstUnusedHomeIcon(["cottage", "apartment", "cabin"])).toBe("beach");
    expect(firstUnusedHomeIcon(HOME_ICONS)).toBe("cottage");
  });
});
