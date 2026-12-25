import { describe, expect, it } from "vitest";
import { type HomeBannerState, homeBanners } from "./homeBanner";

const none: HomeBannerState = {
  waitingReceipts: false,
  monthlyRecap: false,
  reminders: false,
  invite: false,
  assistant: false,
};
const all: HomeBannerState = {
  waitingReceipts: true,
  monthlyRecap: true,
  reminders: true,
  invite: true,
  assistant: true,
};

describe("homeBanners", () => {
  it("hands the slot down in order as each banner is done with", () => {
    expect(homeBanners(all, false)).toEqual(["waitingReceipts"]);
    expect(homeBanners({ ...all, waitingReceipts: false }, false)).toEqual(["monthlyRecap"]);
    expect(homeBanners({ ...all, waitingReceipts: false, monthlyRecap: false }, false)).toEqual([
      "reminders",
    ]);
    expect(homeBanners({ ...none, invite: true, assistant: true }, false)).toEqual(["invite"]);
    expect(homeBanners({ ...none, assistant: true }, false)).toEqual(["assistant"]);
    expect(homeBanners(none, false)).toEqual([]);
  });

  it("shows nothing while an earlier banner is still loading", () => {
    expect(homeBanners({ ...all, waitingReceipts: undefined }, false)).toEqual([]);
    expect(homeBanners({ ...none, reminders: undefined, assistant: true }, false)).toEqual([]);
  });

  it("does not wait for a later banner", () => {
    expect(homeBanners({ ...none, invite: true, assistant: undefined }, false)).toEqual(["invite"]);
  });

  it("shows a check with a deadline beside what ranks before it, also while that loads", () => {
    expect(homeBanners(all, true)).toEqual(["reminders", "waitingReceipts"]);
    expect(homeBanners({ ...all, waitingReceipts: false }, true)).toEqual([
      "reminders",
      "monthlyRecap",
    ]);
    expect(homeBanners({ ...all, waitingReceipts: undefined }, true)).toEqual(["reminders"]);
  });

  it("keeps the invite and the promo waiting behind a check with a deadline", () => {
    const state = { ...all, waitingReceipts: false, monthlyRecap: false };
    expect(homeBanners(state, true)).toEqual(["reminders"]);
  });
});
