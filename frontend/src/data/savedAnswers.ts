import { hashKey, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { createStore, promisifyRequest } from "idb-keyval";
import type { Me } from "../ui/model";
import { ApiError, isRefusal } from "./api";
import { type Change, savers } from "./receive";
import { householdOf, keys } from "./sync";

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Raise it when the app can no longer read what it saved. Older answers are then thrown away. */
const VERSION = "6";
const nonPersistedKeys = new Set([
  "analyticsConfig",
  "invite",
  "forwardingRequests",
  "receiptMailboxes",
  "receiptAddress",
  "receiptShortcut",
  "mailFailures",
  "waitingReceipts",
]);

type SavedAnswer = { version: string; queryKey: QueryKey; data: unknown };

const store = createStore("keyval-store", "keyval");
const answeredKey = (userId: string) => `speis.answered.${userId}`;
const prefixOf = (userId: string) => `speis.answer.${userId}.`;
const answersOf = (userId: string) =>
  IDBKeyRange.bound(prefixOf(userId), `${prefixOf(userId)}\uffff`);
/** Where versions before this one kept every answer, as one text. */
const earlierKey = (userId: string) => `speis.cache.${userId}`;
const isFresh = (answeredAt = 0) => Date.now() - answeredAt <= WEEK_MS;

const refusedBy = (error: unknown) => error instanceof ApiError && isRefusal(error.status);

/**
 * This answer is shown, but the last request for it failed for good without a refusal. One that never
 * arrived does not count: its screen offers a retry, which asking again would take away.
 */
export const outdated = ({ state }: Query) =>
  state.data !== undefined &&
  state.status === "error" &&
  state.fetchStatus === "idle" &&
  !refusedBy(state.error);

/** Removes everything saved for this account, in the shape of this version and of earlier ones. */
export function forgetAnswers(userId: string): Promise<void> {
  return store("readwrite", (saved) => {
    saved.delete(answersOf(userId));
    saved.delete(answeredKey(userId));
    saved.delete(earlierKey(userId));
    return promisifyRequest(saved.transaction);
  });
}

/**
 * Keeps the server's answers on the device, one record each. A record changes only when the server
 * says something, at that moment, and only by what it said. A tab that hears nothing writes nothing,
 * so it cannot undo what another tab heard. No two answers are ever compared.
 */
export function createSavedAnswers(client: QueryClient, userId: string) {
  let active = false;
  const nameOf = (queryKey: QueryKey) => prefixOf(userId) + hashKey(queryKey);

  function write(act: (saved: IDBObjectStore) => void) {
    if (!active) return;
    void store("readwrite", (saved) => {
      act(saved);
      return promisifyRequest(saved.transaction);
    }).catch(() => undefined);
  }

  function put(saved: IDBObjectStore, queryKey: QueryKey, data: unknown) {
    if (data == null || nonPersistedKeys.has(String(queryKey[0]))) return;
    saved.put({ version: VERSION, queryKey, data } satisfies SavedAnswer, nameOf(queryKey));
    if (queryKey[0] !== keys.me[0]) return;
    // The profile lists the households the person may see. Nothing of any other one stays.
    const households = new Set((data as Me).households.map((h) => h.id));
    const names = saved.getAllKeys(answersOf(userId));
    names.onsuccess = () => {
      for (const name of names.result) {
        const id = householdOf(JSON.parse(String(name).slice(prefixOf(userId).length)));
        if (id && !households.has(id)) saved.delete(name);
      }
    };
  }

  /** Reads and writes in one transaction, so two tabs cannot lose each other's change. */
  function change(saved: IDBObjectStore, queryKey: QueryKey, confirmed: Change) {
    const before = saved.get(nameOf(queryKey));
    before.onsuccess = () => {
      const answer: SavedAnswer | undefined = before.result;
      put(saved, queryKey, confirmed(answer?.version === VERSION ? answer.data : undefined));
    };
  }

  savers.set(client, (queryKey, answer) =>
    write((saved) => {
      if (typeof answer === "function") change(saved, queryKey, answer as Change);
      else put(saved, queryKey, answer);
    }),
  );
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { action, query } = event;
    if (action.type === "success" && !action.manual) {
      write((saved) => put(saved, query.queryKey, action.data));
    } else if ((action.type === "failed" || action.type === "error") && refusedBy(action.error)) {
      write((saved) => saved.delete(nameOf(query.queryKey)));
    }
  });

  /** What the device holds, unless the server has not answered for a week. */
  function read(): Promise<SavedAnswer[]> {
    return store("readwrite", (saved) => {
      const answeredAt = saved.get(answeredKey(userId));
      const earlier = saved.get(earlierKey(userId));
      const found = saved.getAll(answersOf(userId));
      return new Promise((resolve, reject) => {
        saved.transaction.onabort = () => reject(saved.transaction.error);
        found.onsuccess = () => {
          saved.delete(earlierKey(userId));
          if (isFresh(answeredAt.result)) {
            return resolve(
              found.result.filter((answer: SavedAnswer) => answer.version === VERSION),
            );
          }
          saved.delete(answersOf(userId));
          saved.delete(answeredKey(userId));
          const copy = earlier.result && JSON.parse(earlier.result);
          if (copy?.buster !== VERSION || !isFresh(copy.timestamp)) return resolve([]);
          const taken: SavedAnswer[] = copy.clientState.queries
            .filter((query: Query) => query.state.data != null)
            .map(({ queryKey, state }: Query) => ({
              version: VERSION,
              queryKey,
              data: state.data,
            }));
          for (const answer of taken) saved.put(answer, nameOf(answer.queryKey));
          saved.put(copy.timestamp, answeredKey(userId));
          resolve(taken);
        };
      });
    });
  }

  return {
    /** Shows what the device holds, and saves from here on. */
    async load() {
      for (const { queryKey, data } of await read().catch(() => [])) {
        // It may be old, so each screen asks for it again.
        client.setQueryData(queryKey, data, { updatedAt: 0 });
      }
      active = true;
    },
    /** The server gave an answer that succeeded. What the device holds is good for another week. */
    renew: () => write((saved) => saved.put(Date.now(), answeredKey(userId))),
    async close() {
      active = false;
      unsubscribe();
      await forgetAnswers(userId).catch(() => undefined);
    },
  };
}
