import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { Me } from "../ui/model";
import { toMe } from "./map";
import { createMembershipSaver, keys } from "./queries";
import type { ApiMe, SpeisData } from "./speis";

function response(
  expiry: boolean,
  trips: boolean,
  check = true,
  checkEveryDays = 7,
  combineCheckWithExpiry = true,
  freezer = true,
  afterMonths = 3,
  everyDays = 30,
): ApiMe {
  return {
    id: "anna",
    display_name: "Anna",
    email: "anna@example.test",
    avatar_url: null,
    locale: "de",
    onboarded: true,
    digest_times: ["08:00"],
    push_devices: 0,
    closed_prompts: [],
    reminders_paused_until: null,
    main_household_id: "home",
    households: [
      {
        id: "home",
        name: "Home",
        member_count: 2,
        owner_count: 1,
        role: "owner",
        icon: "cottage",
        notify_expiry: expiry,
        expiry_warning_days: [2, 0, -1],
        notify_check: check,
        check_every_days: checkEveryDays,
        combine_check_with_expiry: combineCheckWithExpiry,
        notify_freezer: freezer,
        freezer_after_months: afterMonths,
        freezer_every_days: everyDays,
        notify_trips: trips,
        notify_receipts: true,
        receipt_push_silent: true,
        can_personalize: false,
        check_remind_at: null,
        show_after_shop: true,
        check_reminder_delay_minutes: 60,
      },
    ],
  };
}

function pendingResponse() {
  let resolve!: (value: ApiMe) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ApiMe>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it.each([
  { first: "expiry", fails: true },
  { first: "trips", fails: true },
  { first: "expiry", fails: false },
  { first: "trips", fails: false },
])(
  "merges independent switches when $first completes first and expiry failure is $fails",
  async ({ first, fails }) => {
    const client = new QueryClient();
    client.setQueryData(keys.me, toMe(response(true, true)));
    const expiry = pendingResponse();
    const trips = pendingResponse();
    const data = {
      updateMembership: vi
        .fn<SpeisData["updateMembership"]>()
        .mockReturnValueOnce(expiry.promise)
        .mockReturnValueOnce(trips.promise),
    };
    const save = createMembershipSaver(data, client, "home");
    const a = save({ notify_expiry: false }).catch((error: Error) => error.message);
    const b = save({ notify_trips: false });
    client.setQueryData<Me>(
      keys.me,
      (current) => current && { ...current, digestTimes: ["09:00"] },
    );
    async function finishExpiry() {
      if (fails) expiry.reject(new Error("offline"));
      else expiry.resolve(response(false, true));
      expect(await a).toBe(fails ? "offline" : undefined);
    }
    if (first === "expiry") await finishExpiry();
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(false);
    trips.resolve(response(true, false));
    await b;
    if (first === "trips") {
      expect(client.getQueryState(keys.me)?.isInvalidated).toBe(false);
      await finishExpiry();
    }
    expect(client.getQueryData(keys.me)).toMatchObject({
      households: [{ notifyTrips: false, notifyExpiry: fails, notifyCheck: true }],
      digestTimes: ["09:00"],
    });
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
  },
);

it("merges independent notify_check updates without clobbering other switches", async () => {
  const client = new QueryClient();
  client.setQueryData(keys.me, toMe(response(true, true, true)));
  const check = pendingResponse();
  const trips = pendingResponse();
  const data = {
    updateMembership: vi
      .fn<SpeisData["updateMembership"]>()
      .mockReturnValueOnce(check.promise)
      .mockReturnValueOnce(trips.promise),
  };
  const save = createMembershipSaver(data, client, "home");
  const a = save({ notify_check: false });
  const b = save({ notify_trips: false });
  trips.resolve(response(true, false, true));
  await b;
  expect(client.getQueryState(keys.me)?.isInvalidated).toBe(false);
  check.resolve(response(true, true, false));
  await a;
  expect(client.getQueryData(keys.me)).toMatchObject({
    households: [{ notifyExpiry: true, notifyCheck: false, notifyTrips: false }],
  });
  expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
});

it("merges independent freezer reminder settings without clobbering other fields", async () => {
  const client = new QueryClient();
  client.setQueryData(keys.me, toMe(response(true, true, true, 7, true, true, 3, 30)));
  const months = pendingResponse();
  const days = pendingResponse();
  const data = {
    updateMembership: vi
      .fn<SpeisData["updateMembership"]>()
      .mockReturnValueOnce(months.promise)
      .mockReturnValueOnce(days.promise),
  };
  const save = createMembershipSaver(data, client, "home");
  const a = save({ freezer_after_months: 6 });
  const b = save({ freezer_every_days: 14, notify_freezer: false });
  days.resolve(response(true, true, true, 7, true, false, 3, 14));
  await b;
  months.resolve(response(true, true, true, 7, true, true, 6, 30));
  await a;
  expect(client.getQueryData(keys.me)).toMatchObject({
    households: [
      {
        notifyFreezer: false,
        freezerAfterMonths: 6,
        freezerEveryDays: 14,
      },
    ],
  });
});

it("merges independent check_every_days and combine_check_with_expiry updates", async () => {
  const client = new QueryClient();
  client.setQueryData(keys.me, toMe(response(true, true, true, 7, true)));
  const cadence = pendingResponse();
  const combine = pendingResponse();
  const data = {
    updateMembership: vi
      .fn<SpeisData["updateMembership"]>()
      .mockReturnValueOnce(cadence.promise)
      .mockReturnValueOnce(combine.promise),
  };
  const save = createMembershipSaver(data, client, "home");
  const a = save({ check_every_days: 14 });
  const b = save({ combine_check_with_expiry: false });
  combine.resolve(response(true, true, true, 7, false));
  await b;
  cadence.resolve(response(true, true, true, 14, true));
  await a;
  expect(client.getQueryData(keys.me)).toMatchObject({
    households: [{ checkEveryDays: 14, combineCheckWithExpiry: false }],
  });
});
