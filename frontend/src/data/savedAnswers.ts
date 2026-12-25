import { hashKey, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { createStore, promisifyRequest } from "idb-keyval";
import type { Me } from "../ui/model";
import { ApiError, isRefusal } from "./api";
import { savers } from "./receive";
import { householdOf, keys } from "./sync";

/** Raise it when the app can no longer read what it saved. Older answers are then thrown away. */
const VERSION = "6";

type SavedAnswer = { version: string; queryKey: QueryKey; data: unknown };

const store = createStore("keyval-store", "keyval");
const answeredKey = (userId: string) => `speis.answered.${userId}`;
const prefixOf = (userId: string) => `speis.answer.${userId}.`;
const answersOf = (userId: string) =>
  IDBKeyRange.bound(prefixOf(userId), `${prefixOf(userId)}\uffff`);
/** Where versions before this one kept every answer, as one text. */
const earlierKey = (userId: string) => `speis.cache.${userId}`;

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

/** Runs `act` in one transaction, and waits until the device has kept its result. */
const commit = (act: (saved: IDBObjectStore) => void): Promise<void> =>
  store("readwrite", (saved) => {
    act(saved);
    return promisifyRequest(saved.transaction);
  });

/** Removes everything saved for this account, in the shape of this version and of earlier ones. */
export function forgetAnswers(userId: string): Promise<void> {
  return commit((saved) => {
    saved.delete(answersOf(userId));
    saved.delete(answeredKey(userId));
    saved.delete(earlierKey(userId));
  });
}

/** Reads the text that versions before this one kept, unless the app can no longer use it. */
function parseEarlier(text: string | undefined) {
  const copy = text && JSON.parse(text);
  if (copy?.buster !== VERSION) return null;
  const answers: SavedAnswer[] = copy.clientState.queries
    .filter((query: Query) => query.state.data != null)
    .map(({ queryKey, state }: Query) => ({ version: VERSION, queryKey, data: state.data }));
  return { answeredAt: copy.timestamp as number, answers };
}

/**
 * Keeps the server's answers on the device, one record each. A record changes only when the server
 * says something, at that moment, and only by what it said. A tab that hears nothing writes nothing,
 * so it cannot undo what another tab heard. No two answers are ever compared.
 */
export function createSavedAnswers(
  client: QueryClient,
  userId: string,
  { maxAge, skipped }: { maxAge: number; skipped: ReadonlySet<string> },
) {
  let active = false;
  const isFresh = (answeredAt = 0) => Date.now() - answeredAt <= maxAge;
  const nameOf = (queryKey: QueryKey) => prefixOf(userId) + hashKey(queryKey);

  function write(act: (saved: IDBObjectStore) => void) {
    if (active) void commit(act).catch(() => undefined);
  }

  function put(saved: IDBObjectStore, queryKey: QueryKey, data: unknown) {
    if (data == null || skipped.has(String(queryKey[0]))) return;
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

  savers.set(client, {
    replace: (queryKey, data) => write((saved) => put(saved, queryKey, data)),
    /** Reads and writes in one transaction, so two tabs cannot lose each other's change. */
    change: (queryKey, confirmed) =>
      write((saved) => {
        const before = saved.get(nameOf(queryKey));
        before.onsuccess = () => {
          const answer: SavedAnswer | undefined = before.result;
          put(saved, queryKey, confirmed(answer?.version === VERSION ? answer.data : undefined));
        };
      }),
  });
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { action, query } = event;
    if (action.type === "success" && !action.manual) {
      write((saved) => put(saved, query.queryKey, action.data));
    } else if ((action.type === "failed" || action.type === "error") && refusedBy(action.error)) {
      write((saved) => saved.delete(nameOf(query.queryKey)));
    }
  });

  /** What the device holds, unless the server last answered longer than `maxAge` ago. */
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
          const copy = parseEarlier(earlier.result);
          if (!copy || !isFresh(copy.answeredAt)) return resolve([]);
          for (const answer of copy.answers) saved.put(answer, nameOf(answer.queryKey));
          saved.put(copy.answeredAt, answeredKey(userId));
          resolve(copy.answers);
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
    /** The server gave an answer that succeeded. What the device holds is good for another `maxAge`. */
    renew: () => write((saved) => saved.put(Date.now(), answeredKey(userId))),
    async close() {
      active = false;
      unsubscribe();
      await forgetAnswers(userId).catch(() => undefined);
    },
  };
}
