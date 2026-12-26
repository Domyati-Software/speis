import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { type Outcome, outcomeOf } from "./outcome";
import { receive } from "./receive";

/** A change that is shown at once and sent later: `save` sends it, `undo` takes it back. */
export type Deferred = { save: () => Promise<Outcome>; undo: () => void };

/** Calls `then` once the server has answered the query again, or nobody needs it any more. */
function onNextAnswer(client: QueryClient, queryHash: string, then: () => void) {
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== queryHash) return;
    const answered =
      event.type === "updated" && event.action.type === "success" && !event.action.manual;
    if (!answered && event.type !== "removed") return;
    stop();
    then();
  });
}

/**
 * Changes a page shows while their toast still offers to undo them, each made to the data of one
 * query. They stay out of the cache, which holds only what the server said, and each reader makes
 * them to that. So an answer that arrives in the meantime cannot bring back what someone just
 * removed.
 */
export function unsavedChanges<T>() {
  type Unsaved = { queryHash: string; change: (shown: T) => T };
  let list: readonly Unsaved[] = [];
  const readers = new Set<() => void>();
  const update = (next: typeof list) => {
    list = next;
    for (const read of readers) read();
  };
  return {
    list: () => list,
    subscribe(read: () => void) {
      readers.add(read);
      return () => void readers.delete(read);
    },
    /** `change` is also made to the server's answer when `request` stores one, so making it twice
     * has to be the same as once. */
    add(
      client: QueryClient,
      queryKey: QueryKey,
      change: (shown: T) => T,
      request: () => Promise<unknown>,
    ): Deferred {
      const unsaved = { queryHash: hashKey(queryKey), change };
      const drop = () => update(list.filter((other) => other !== unsaved));
      const ask = () => void client.invalidateQueries({ queryKey, exact: true });
      const undo = () => {
        drop();
        ask();
      };
      update([...list, unsaved]);
      const save = async () => {
        const outcome = await outcomeOf(request);
        if (outcome.kind === "unknown") {
          // The server may have it. It stays as it is shown until the server says what holds.
          onNextAnswer(client, unsaved.queryHash, drop);
          ask();
          return outcome;
        }
        if (outcome.kind === "saved")
          receive<T>(client, queryKey, (saved) => saved && change(saved));
        undo();
        return outcome;
      };
      return { save, undo };
    },
  };
}

/** The unsaved changes to a query's data: `pending` when there are any, `apply` makes them. */
export function useUnsaved<T>(
  { subscribe, list }: ReturnType<typeof unsavedChanges<T>>,
  queryKey: QueryKey,
) {
  const all = useSyncExternalStore(subscribe, list, list);
  const queryHash = hashKey(queryKey);
  return useMemo(() => {
    const changes = all.filter((unsaved) => unsaved.queryHash === queryHash);
    return {
      pending: changes.length > 0,
      apply: (saved: T) => changes.reduce((shown, { change }) => change(shown), saved),
    };
  }, [all, queryHash]);
}
