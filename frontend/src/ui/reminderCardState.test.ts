import { describe, expect, it } from "vitest";
import type { StockItem } from "./model";
import { offersCheck, type ReminderCardInputs, reminderCard } from "./reminderCardState";

const TODAY = "2026-12-14";

function lot(id: string, expiresOn: string | null): StockItem {
  return {
    id,
    key: { food_id: id, location_id: "fridge", expires_on: expiresOn, variant: null },
    foodId: id,
    names: { de: id, en: id },
    short: { de: "BR", en: "BR" },
    icon: null,
    variant: null,
    needsVariant: false,
    category: "bread",
    tile: "cream",
    location: { id: "fridge", name: "Kühlschrank", kind: "fridge" },
    level: "full",
    units: 1,
    expiresOn,
    dateKind: "best_before",
    openedOn: null,
    needsReview: false,
    estimated: true,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: TODAY,
    addedBy: null,
    confirmedOn: TODAY,
    source: null,
  };
}

const bread = lot("bread", "2026-12-18");
const inputs = (more: Partial<ReminderCardInputs> = {}): ReminderCardInputs => ({
  push: "ask",
  accountDevices: 0,
  closed: false,
  expiry: true,
  paused: false,
  stock: [lot("rice", null), lot("milk", "2026-12-20"), bread, lot("old", "2026-12-10")],
  today: TODAY,
  attempt: "idle",
  ...more,
});

describe("reminderCard", () => {
  it("offers reminders named after the soonest date still ahead", () => {
    expect(reminderCard(inputs())).toEqual({
      kind: "offer",
      prompts: true,
      first: bread,
      on: "2026-12-18",
    });
  });

  it("re-registers a browser that already allowed reminders without asking again", () => {
    expect(reminderCard(inputs({ push: "not-signed-up" }))).toMatchObject({
      kind: "offer",
      prompts: false,
    });
  });

  it("waits for food with a date", () => {
    expect(reminderCard(inputs({ stock: [] })).kind).toBe("hidden");
    expect(reminderCard(inputs({ stock: [lot("rice", null)] })).kind).toBe("hidden");
    expect(reminderCard(inputs({ stock: [lot("old", "2026-12-13")] })).kind).toBe("hidden");
    expect(reminderCard(inputs({ stock: [lot("today", TODAY)] }))).toMatchObject({ on: TODAY });
  });

  it("stays away once the account is reached or the person closed it", () => {
    expect(reminderCard(inputs({ accountDevices: 1 })).kind).toBe("hidden");
    expect(reminderCard(inputs({ closed: true })).kind).toBe("hidden");
    expect(reminderCard(inputs({ attempt: "closed" })).kind).toBe("hidden");
  });

  it("offers nothing where this browser cannot help or is still being read", () => {
    for (const push of ["blocked", "unsupported", undefined] as const) {
      expect(reminderCard(inputs({ push })).kind).toBe("hidden");
    }
  });

  it("signs up again in one tap when this browser thinks it is on but the server has no device", () => {
    expect(reminderCard(inputs({ push: "on" }))).toMatchObject({ kind: "offer", prompts: false });
    expect(reminderCard(inputs({ push: "on", accountDevices: 1 })).kind).toBe("hidden");
  });

  it("promises nothing while reminders are paused", () => {
    expect(reminderCard(inputs({ push: "ask", paused: true }))).toEqual({ kind: "hidden" });
  });

  it("promises nothing for a household that sends this person no expiry reminders", () => {
    expect(reminderCard(inputs({ expiry: false })).kind).toBe("hidden");
  });

  it("shows an iPhone in Safari the way to the Home Screen instead of a dead button", () => {
    expect(reminderCard(inputs({ push: "home-screen-only" })).kind).toBe("ios-home-screen");
  });

  it("keeps what the person started on screen, even once the account is reached", () => {
    for (const attempt of ["registering", "failed", "done"] as const) {
      expect(reminderCard(inputs({ attempt, push: "on", accountDevices: 1 }))).toEqual({
        kind: attempt,
        first: bread,
        on: "2026-12-18",
      });
    }
  });
});

describe("the check inside the card", () => {
  it("is offered only where reminders can come on from the card", () => {
    const shown = (push: ReminderCardInputs["push"]) => reminderCard(inputs({ push }));
    expect(offersCheck(shown("ask"))).toBe(true);
    expect(offersCheck(shown("not-signed-up"))).toBe(true);
    expect(offersCheck(reminderCard(inputs({ attempt: "failed" })))).toBe(true);
    // Safari outside the Home Screen: signing up has to happen in the installed app.
    expect(offersCheck(shown("home-screen-only"))).toBe(false);
  });
});
