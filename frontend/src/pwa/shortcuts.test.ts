import { describe, expect, it } from "vitest";
import { activeHouseholdId, openTarget } from "./shortcuts";

describe("openTarget", () => {
  it("knows the targets of the manifest's /open/ shortcuts and opens the household otherwise", () => {
    expect(["add", "shopping", "check"].map(openTarget)).toEqual(["add", "shopping", "check"]);
    expect(["home", "settings", ""].map(openTarget)).toEqual(["home", "home", "home"]);
  });
});

describe("activeHouseholdId", () => {
  const me = {
    mainHouseholdId: "home-main",
    households: [{ id: "home-main" }, { id: "home-vacation" }],
  };

  it("prefers the last household on this device when the user still belongs to it", () => {
    expect(activeHouseholdId(me, "home-vacation")).toBe("home-vacation");
  });

  it("falls back to the main household when last is missing or no longer a membership", () => {
    expect(activeHouseholdId(me, null)).toBe("home-main");
    expect(activeHouseholdId(me, "home-left")).toBe("home-main");
  });
});
