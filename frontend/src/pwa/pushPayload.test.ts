import { describe, expect, it } from "vitest";
import { arrivedLate, isSilent, type Push } from "./pushPayload";

const check: Push = {
  title: "Noch Skyr da?",
  body: "Vor dem Einkauf kurz prüfen",
  url: "/h/home/check-one?nudge=n",
  tag: "check:home",
  badge: null,
  deadline: "2027-01-04T20:00:00+01:00",
};

describe("a push with a deadline", () => {
  it("shows until its deadline and is dropped from then on", () => {
    expect(arrivedLate(check, Date.parse("2027-01-04T19:59:59+01:00"))).toBe(false);
    expect(arrivedLate(check, Date.parse("2027-01-04T20:00:00+01:00"))).toBe(true);
    expect(arrivedLate(check, Date.parse("2027-01-05T08:00:00+01:00"))).toBe(true);
  });

  it("always shows a push without one", () => {
    expect(arrivedLate({ ...check, deadline: null }, Date.parse("2030-01-01"))).toBe(false);
    expect(arrivedLate({ ...check, deadline: undefined })).toBe(false);
  });
});

describe("silent push preference", () => {
  it("honors an explicit server flag over the tag fallback", () => {
    expect(isSilent({ ...check, tag: "ebon:1", silent: false })).toBe(false);
    expect(isSilent({ ...check, tag: "receipt:1", silent: true })).toBe(true);
  });

  it("falls back to silent only for ebon tags when silent is omitted or null", () => {
    expect(isSilent({ ...check, tag: "ebon:1", silent: null })).toBe(true);
    expect(isSilent({ ...check, tag: "ebon:1", silent: undefined })).toBe(true);
    expect(isSilent({ ...check, tag: "receipt:1", silent: null })).toBeUndefined();
  });
});
