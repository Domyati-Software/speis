import { describe, expect, it } from "vitest";
import { type HomeBannerState, homeBanner } from "./homeBanner";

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

describe("homeBanner", () => {
  it("hands the slot down in order as each banner is done with", () => {
    expect(homeBanner(all)).toBe("waitingReceipts");
    expect(homeBanner({ ...all, waitingReceipts: false })).toBe("monthlyRecap");
    expect(homeBanner({ ...all, waitingReceipts: false, monthlyRecap: false })).toBe("reminders");
    expect(homeBanner({ ...none, invite: true, assistant: true })).toBe("invite");
    expect(homeBanner({ ...none, assistant: true })).toBe("assistant");
    expect(homeBanner(none)).toBeNull();
  });

  it("shows nothing while an earlier banner is still loading", () => {
    expect(homeBanner({ ...all, waitingReceipts: undefined })).toBeNull();
    expect(homeBanner({ ...none, reminders: undefined, assistant: true })).toBeNull();
  });

  it("does not wait for a later banner", () => {
    expect(homeBanner({ ...none, invite: true, assistant: undefined })).toBe("invite");
  });
});
