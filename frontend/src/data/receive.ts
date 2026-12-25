import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** What an answer that confirms only a part makes of the data before it. */
export type Change = (before: unknown) => unknown;

/** Saves an answer, or the change it confirms, on the device. Each client has one, once signed in. */
export const savers = new WeakMap<
  QueryClient,
  (queryKey: QueryKey, answer: unknown | Change) => void
>();

/**
 * Shows and saves what the server answered to a write. Pass a function when the answer confirms only
 * a part. It then changes the screen and the saved answer separately, as another tab may have saved
 * something newer than this tab shows. A change the server has not confirmed goes through
 * `setQueryData`, which does not save it.
 */
export function receive<T>(
  client: QueryClient,
  queryKey: QueryKey,
  answer: T | ((before: T | undefined) => T | undefined),
) {
  client.setQueryData<unknown>(queryKey, answer);
  savers.get(client)?.(queryKey, answer);
}
