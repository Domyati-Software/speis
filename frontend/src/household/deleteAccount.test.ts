import { describe, expect, it } from "vitest";
import type { HouseholdRef } from "../ui/model";
import { planAccountDeletion } from "./deleteAccount";

function household(overrides: Partial<HouseholdRef> & { id: string; name: string }): HouseholdRef {
  return {
    icon: "cottage",
    role: "owner",
    isMain: false,
    canPersonalize: false,
    checkRemindAt: null,
    showAfterShop: true,
    checkReminderDelayMinutes: 60,
    members: 1,
    owners: 1,
    notifyTrips: true,
    notifyExpiry: true,
    expiryWarningDays: [2, 0, -1],
    notifyCheck: true,
    checkEveryDays: 7,
    combineCheckWithExpiry: true,
    notifyFreezer: true,
    freezerAfterMonths: 3,
    freezerEveryDays: 30,
    notifyReceipts: true,
    receiptPushSilent: true,
    ...overrides,
  };
}

describe("planAccountDeletion", () => {
  it("marks solo households for deletion", () => {
    const solo = household({ id: "solo", name: "Zuhause", members: 1, owners: 1, role: "owner" });
    expect(planAccountDeletion([solo])).toEqual({
      deletedHouseholds: [solo],
      transferredHouseholds: [],
      keptHouseholds: [],
    });
  });

  it("keeps shared households where the user is a member", () => {
    const shared = household({ id: "wg", name: "WG", members: 3, owners: 1, role: "member" });
    expect(planAccountDeletion([shared])).toEqual({
      deletedHouseholds: [],
      transferredHouseholds: [],
      keptHouseholds: [shared],
    });
  });

  it("keeps shared households where the user is a co-owner", () => {
    const shared = household({
      id: "family",
      name: "Familie",
      members: 2,
      owners: 2,
      role: "owner",
    });
    expect(planAccountDeletion([shared])).toEqual({
      deletedHouseholds: [],
      transferredHouseholds: [],
      keptHouseholds: [shared],
    });
  });

  it("marks shared households where the user is sole owner for transfer", () => {
    const transferred = household({
      id: "family",
      name: "Familie",
      members: 2,
      owners: 1,
      role: "owner",
    });
    expect(planAccountDeletion([transferred])).toEqual({
      deletedHouseholds: [],
      transferredHouseholds: [transferred],
      keptHouseholds: [],
    });
  });

  it("handles mixed combinations of solo, transferred, and kept households", () => {
    const solo = household({ id: "solo", name: "Zuhause", members: 1, owners: 1, role: "owner" });
    const transferred = household({
      id: "family",
      name: "Familie",
      members: 3,
      owners: 1,
      role: "owner",
    });
    const memberHome = household({
      id: "wg",
      name: "WG",
      members: 4,
      owners: 1,
      role: "member",
    });
    const coOwnerHome = household({
      id: "cabin",
      name: "Ferienhaus",
      members: 2,
      owners: 2,
      role: "owner",
    });
    expect(planAccountDeletion([solo, transferred, memberHome, coOwnerHome])).toEqual({
      deletedHouseholds: [solo],
      transferredHouseholds: [transferred],
      keptHouseholds: [memberHome, coOwnerHome],
    });
  });
});
