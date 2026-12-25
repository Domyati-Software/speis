/** The secondary banners of Eat soon, first come first: what waits for an answer, then what is
 * only there these days, then the setup steps, then the promo. */
const HOME_BANNERS = [
  "waitingReceipts",
  "monthlyRecap",
  "reminders",
  "invite",
  "assistant",
] as const;

export type HomeBanner = (typeof HOME_BANNERS)[number];

/** Whether each banner has something to show, undefined while that is still loading. */
export type HomeBannerState = Record<HomeBanner, boolean | undefined>;

/**
 * The banners Eat soon shows: the first in the order, and above it the reminder offer while its
 * check has a deadline (`checkIsDue`), so nothing hides the check until it can no longer be
 * booked. The check still keeps its place in the order, so the invite and the promo wait for it.
 *
 * The order waits for a banner that is still loading before it falls back to a later one, so a
 * banner never appears only to be replaced a moment later.
 */
export function homeBanners(state: HomeBannerState, checkIsDue: boolean): HomeBanner[] {
  const first = HOME_BANNERS.find((banner) => state[banner] !== false);
  const slot = first && state[first] ? [first] : [];
  return checkIsDue && first !== "reminders" ? ["reminders", ...slot] : slot;
}
