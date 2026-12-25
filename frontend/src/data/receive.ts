import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** What an answer that confirms only a part makes of the data before it. */
export type Change = (before: unknown) => unknown;

/** Saves on the device what the server said. */
export type Saver = {
  replace: (queryKey: QueryKey, data: unknown) => void;
  change: (queryKey: QueryKey, confirmed: Change) => void;
};

/** Each client has one, once signed in. */
export const savers = new WeakMap<QueryClient, Saver>();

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
  const saver = savers.get(client);
  if (typeof answer === "function") saver?.change(queryKey, answer as Change);
  else saver?.replace(queryKey, answer);
}
