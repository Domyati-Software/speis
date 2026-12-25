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
 * The one banner Eat soon shows. It waits for a banner that is still loading before it falls
 * back to a later one, so a banner never appears only to be replaced a moment later.
 */
export function homeBanner(state: HomeBannerState): HomeBanner | null {
  const first = HOME_BANNERS.find((banner) => state[banner] !== false);
  return first && state[first] ? first : null;
}
