import { describe, expect, it } from "vitest";
import { firstUnusedHomeIcon } from "../ui/HomeIcon";
import { HOME_ICONS } from "../ui/model";
import { nextHouseholdId, targetTabPath } from "./HomeSwitcher";

describe("nextHouseholdId", () => {
  const homes = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("wraps forward and backward across households", () => {
    expect(nextHouseholdId(homes, "a", "next")).toBe("b");
    expect(nextHouseholdId(homes, "c", "next")).toBe("a");
    expect(nextHouseholdId(homes, "a", "prev")).toBe("c");
    expect(nextHouseholdId(homes, "b", "prev")).toBe("a");
  });

  it("returns null for a single household or unknown id", () => {
    expect(nextHouseholdId([{ id: "a" }], "a", "next")).toBeNull();
    expect(nextHouseholdId([], "a", "next")).toBeNull();
    expect(nextHouseholdId(homes, "missing", "next")).toBeNull();
  });
});

describe("targetTabPath", () => {
  it("preserves top-level tab routes", () => {
    expect(targetTabPath("/h/a", "b")).toBe("/h/b");
    expect(targetTabPath("/h/a/inventory", "b")).toBe("/h/b/inventory");
    expect(targetTabPath("/h/a/recipes", "b")).toBe("/h/b/recipes");
    expect(targetTabPath("/h/a/shopping", "b")).toBe("/h/b/shopping");
    expect(targetTabPath("/h/a/settings", "b")).toBe("/h/b/settings");
  });

  it("resets item-specific subroutes to the household root", () => {
    expect(targetTabPath("/h/a/food/123", "b")).toBe("/h/b");
    expect(targetTabPath("/h/a/recipe/456", "b")).toBe("/h/b");
    expect(targetTabPath("/h/a/settings/locations", "b")).toBe("/h/b");
  });
});

describe("firstUnusedHomeIcon", () => {
  it("picks the first icon not taken and falls back to cottage when all are used", () => {
    expect(firstUnusedHomeIcon([])).toBe("cottage");
    expect(firstUnusedHomeIcon(["cottage"])).toBe("apartment");
    expect(firstUnusedHomeIcon(["cottage", "apartment", "cabin"])).toBe("beach");
    expect(firstUnusedHomeIcon(HOME_ICONS)).toBe("cottage");
  });
});
