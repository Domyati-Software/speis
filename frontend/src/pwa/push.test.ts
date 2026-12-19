import { describe, expect, it } from "vitest";
import { type PushInputs, pushState } from "./push";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1";

const inputs = (more: Partial<PushInputs> = {}): PushInputs => ({
  supported: true,
  iosInBrowser: false,
  permission: "granted",
  endpoint: ENDPOINT,
  remembered: ENDPOINT,
  ...more,
});

describe("pushState", () => {
  it("is on when the server has this browser's subscription", () => {
    expect(pushState(inputs())).toBe("on");
  });

  it("is not signed up when the browser replaced its subscription or has none", () => {
    expect(pushState(inputs({ remembered: "https://fcm.googleapis.com/fcm/send/old" }))).toBe(
      "not-signed-up",
    );
    expect(pushState(inputs({ remembered: null }))).toBe("not-signed-up");
    expect(pushState(inputs({ endpoint: null, remembered: null }))).toBe("not-signed-up");
  });

  it("asks until the person answers the phone's prompt", () => {
    expect(pushState(inputs({ permission: "default", endpoint: null }))).toBe("ask");
  });

  it("is blocked once the person refused, even with an old subscription", () => {
    expect(pushState(inputs({ permission: "denied" }))).toBe("blocked");
  });

  it("points an iPhone in Safari to the Home Screen app", () => {
    expect(pushState(inputs({ iosInBrowser: true, supported: false, permission: "default" }))).toBe(
      "home-screen-only",
    );
  });

  it("is unsupported where the browser or the server cannot push", () => {
    expect(pushState(inputs({ supported: false }))).toBe("unsupported");
  });
});
