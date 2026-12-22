import { describe, expect, it, vi } from "vitest";
import { applyAppBadge, type BadgeNavigator, urgentBadgeCount } from "./badge";

const TODAY = "2026-12-21";

describe("urgentBadgeCount", () => {
  it("counts overdue lots, lots expiring today, and waiting receipts while excluding later and undated lots", () => {
    const stock = [
      { expiresOn: "2026-12-19" },
      { expiresOn: "2026-12-21" },
      { expiresOn: "2026-12-22" },
      { expiresOn: null },
    ];

    expect(urgentBadgeCount(stock, 2, TODAY)).toBe(4);
  });

  it("clamps negative waiting counts to zero", () => {
    expect(urgentBadgeCount([{ expiresOn: "2026-12-21" }], -3, TODAY)).toBe(1);
    expect(urgentBadgeCount([], -1, TODAY)).toBe(0);
  });
});

describe("applyAppBadge", () => {
  it("sets the floored count when positive", async () => {
    const setAppBadge = vi.fn(async () => undefined);
    const clearAppBadge = vi.fn(async () => undefined);
    const nav: BadgeNavigator = { setAppBadge, clearAppBadge };

    await applyAppBadge(nav, 3.9);

    expect(setAppBadge).toHaveBeenCalledExactlyOnceWith(3);
    expect(clearAppBadge).not.toHaveBeenCalled();
  });

  it("clears the badge when count is zero, negative, or fractional below one", async () => {
    const setAppBadge = vi.fn(async () => undefined);
    const clearAppBadge = vi.fn(async () => undefined);
    const nav: BadgeNavigator = { setAppBadge, clearAppBadge };

    await applyAppBadge(nav, 0);
    await applyAppBadge(nav, -4);
    await applyAppBadge(nav, 0.7);

    expect(setAppBadge).not.toHaveBeenCalled();
    expect(clearAppBadge).toHaveBeenCalledTimes(3);
  });

  it("ignores missing navigator, missing methods, and rejected promises", async () => {
    await expect(applyAppBadge(undefined, 2)).resolves.toBeUndefined();
    await expect(applyAppBadge({}, 2)).resolves.toBeUndefined();
    await expect(applyAppBadge({}, 0)).resolves.toBeUndefined();

    const failing: BadgeNavigator = {
      setAppBadge: vi.fn(async () => {
        throw new Error("not allowed");
      }),
      clearAppBadge: vi.fn(async () => {
        throw new Error("not allowed");
      }),
    };

    await expect(applyAppBadge(failing, 2)).resolves.toBeUndefined();
    await expect(applyAppBadge(failing, 0)).resolves.toBeUndefined();
  });
});
