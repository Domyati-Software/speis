import { describe, expect, it } from "vitest";
import type { HouseholdRef } from "../ui/model";
import { activeHouseholdId, isShortcutTarget, SHORTCUT_TARGETS } from "./shortcuts";

const household = (id: string, isMain = false): HouseholdRef => ({
  id,
  name: id,
  isMain,
  members: 1,
  notifyTrips: true,
});

describe("isShortcutTarget", () => {
  it("accepts each registered shortcut target and rejects unknown strings", () => {
    for (const target of SHORTCUT_TARGETS) {
      expect(isShortcutTarget(target)).toBe(true);
    }
    expect(isShortcutTarget("settings")).toBe(false);
    expect(isShortcutTarget("")).toBe(false);
  });
});

describe("activeHouseholdId", () => {
  const me = {
    mainHouseholdId: "home-main",
    households: [household("home-main", true), household("home-vacation")],
  };

  it("prefers the last household on this device when the user still belongs to it", () => {
    expect(activeHouseholdId(me, "home-vacation")).toBe("home-vacation");
  });

  it("falls back to the main household when last is missing or no longer a membership", () => {
    expect(activeHouseholdId(me, null)).toBe("home-main");
    expect(activeHouseholdId(me, "home-left")).toBe("home-main");
  });
});
