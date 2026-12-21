import type { IsoDate, StockItem } from "../ui/model";

export type BadgeNavigator = {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/** Lots due today or overdue plus email receipts waiting for review. */
export function urgentBadgeCount(
  stock: readonly Pick<StockItem, "expiresOn">[],
  waitingCount: number,
  today: IsoDate,
): number {
  let urgent = 0;
  for (const item of stock) {
    if (item.expiresOn !== null && item.expiresOn <= today) urgent += 1;
  }
  return urgent + Math.max(0, waitingCount);
}

/** Sets or clears the OS app icon badge, ignoring unsupported browsers and runtime rejections. */
export async function applyAppBadge(nav: BadgeNavigator | undefined, count: number): Promise<void> {
  const n = Math.max(0, Math.floor(count));
  try {
    if (n > 0) await nav?.setAppBadge?.(n);
    else await nav?.clearAppBadge?.();
  } catch {
    // Badging is optional OS presence and must never disrupt the app or service worker.
  }
}
