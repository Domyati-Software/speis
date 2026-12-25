import { hashKey, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { createStore, promisifyRequest, type UseStore } from "idb-keyval";
import type { Me } from "../ui/model";
import { ApiError, isRefusal } from "./api";
import { savers } from "./receive";
import { householdOf, keys } from "./sync";

/** Raise it when the app can no longer read what it saved. Older answers are then thrown away. */
const VERSION = "6";

type SavedAnswer = { version: string; queryKey: QueryKey; data: unknown };

const database = createStore("keyval-store", "keyval");
/** A browser that refuses the database throws at once. Here that is a failure like any other. */
const store: UseStore = async (mode, act) => database(mode, act);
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

/** Removes what any version saved for other accounts than this one. `null` means nobody is signed in. */
export function forgetOthers(userId: string | null): Promise<void> {
  const own = userId ? [prefixOf(userId), answeredKey(userId), earlierKey(userId)] : [];
  return commit((saved) => {
    const names = saved.getAllKeys();
    names.onsuccess = () => {
      for (const name of names.result.map(String)) {
        if (!/^speis\.(answer|answered|cache)(\.|$)/.test(name)) continue;
        if (!own.some((start) => name.startsWith(start))) saved.delete(name);
      }
    };
  });
}

/** The app can read this record. One that it cannot read is skipped and does not cost the others. */
function isReadable(answer: Partial<SavedAnswer> | null | undefined): answer is SavedAnswer {
  if (answer?.version !== VERSION || !Array.isArray(answer.queryKey) || answer.data == null) {
    return false;
  }
  return (
    answer.queryKey[0] !== keys.me[0] || Array.isArray((answer.data as Partial<Me>).households)
  );
}

/** Reads the text that versions before this one kept, unless the app cannot use it. */
function parseEarlier(text: string | undefined) {
  try {
    const { buster, timestamp, clientState } = JSON.parse(text ?? "null");
    if (buster !== VERSION) return null;
    const answers: SavedAnswer[] = clientState.queries
      .map((query: Query | null) => ({
        version: VERSION,
        queryKey: query?.queryKey,
        data: query?.state?.data,
      }))
      .filter(isReadable);
    return { answeredAt: timestamp as number, answers };
  } catch {
    return null;
  }
}

const dataOf = (answer: SavedAnswer | undefined) => (isReadable(answer) ? answer.data : undefined);

/**
 * Keeps the server's answers on the device, one record each. While the app runs, a record changes only
 * when a request for it completes or a change to it is confirmed, and only by what the server said. A
 * tab that hears nothing writes nothing, so it cannot undo what another tab heard. No two answers are
 * ever compared.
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

  /**
   * Saves what the server said. The week begins again in the same step, or not at all. It also begins
   * again for an answer that is not saved, since the device did hear from the server.
   */
  function save(saved: IDBObjectStore, queryKey: QueryKey, data: unknown) {
    put(saved, queryKey, data);
    saved.put(Date.now(), answeredKey(userId));
  }

  savers.set(client, {
    replace: (queryKey, data) => write((saved) => save(saved, queryKey, data)),
    /** Reads and writes in one transaction, so two tabs cannot lose each other's change. */
    change: (queryKey, confirmed) =>
      write((saved) => {
        const before = saved.get(nameOf(queryKey));
        before.onsuccess = () => {
          save(saved, queryKey, confirmed(dataOf(before.result)));
        };
      }),
  });
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { action, query } = event;
    if (action.type === "success" && !action.manual) {
      write((saved) => save(saved, query.queryKey, action.data));
    } else if ((action.type === "failed" || action.type === "error") && refusedBy(action.error)) {
      write((saved) => saved.delete(nameOf(query.queryKey)));
    }
  });

  /** Takes over the copy of an earlier version, and removes what may no longer be shown. */
  function settle(saved: IDBObjectStore) {
    const answered = saved.get(answeredKey(userId));
    const earlier = saved.get(earlierKey(userId));
    const profile = saved.get(nameOf(keys.me));
    profile.onsuccess = () => {
      saved.delete(earlierKey(userId));
      if (isFresh(answered.result)) {
        if (earlier.result !== undefined) {
          keepShared(saved, dataOf(profile.result) as Me | undefined, parseEarlier(earlier.result));
        }
        return;
      }
      saved.delete(answersOf(userId));
      // The time stays, so that a later copy of an earlier version is not taken for the first one.
      if (answered.result !== undefined) return;
      const copy = parseEarlier(earlier.result);
      if (!copy || !isFresh(copy.answeredAt)) return;
      for (const answer of copy.answers) saved.put(answer, nameOf(answer.queryKey));
      saved.put(copy.answeredAt, answeredKey(userId));
    };
  }

  /**
   * An earlier version saved a copy after this one ran: in a page still open after the update, or
   * after a rollback. Nothing tells the two apart, and an update must not cost the household. So a
   * household goes only when the copy has a profile that does not list it. A copy has no profile once
   * the request for it failed. Known limit: if the earlier version heard of a removal and its last
   * copy does not say so, the old list of that household can show until the next connection.
   * `docs/technical-design.md` names the ways into it.
   */
  function keepShared(
    saved: IDBObjectStore,
    me: Me | undefined,
    copy: ReturnType<typeof parseEarlier>,
  ) {
    const profile = copy?.answers.find(({ queryKey }) => queryKey[0] === keys.me[0]);
    if (copy && !profile) return;
    const listed = new Set((profile?.data as Me | undefined)?.households.map((h) => h.id));
    const households = me?.households.filter((h) => listed.has(h.id)) ?? [];
    const main = households.find((h) => h.id === me?.mainHouseholdId) ?? households[0];
    if (main) put(saved, keys.me, { ...me, households, mainHouseholdId: main.id });
    else saved.delete(answersOf(userId));
  }

  async function read(): Promise<[answers: SavedAnswer[], answeredAt?: number]> {
    await commit(settle);
    return store("readonly", (saved) =>
      Promise.all([
        promisifyRequest(saved.getAll(answersOf(userId))),
        promisifyRequest(saved.get(answeredKey(userId))),
      ]),
    );
  }

  return {
    /** Shows what the device holds, and saves from here on. Returns when any tab last heard an answer. */
    async load(): Promise<number> {
      const [saved, answeredAt = 0] = await read().catch((): [SavedAnswer[]] => [[]]);
      for (const answer of saved) {
        // It may be old, so each screen asks for it again.
        if (isReadable(answer)) client.setQueryData(answer.queryKey, answer.data, { updatedAt: 0 });
      }
      active = true;
      return answeredAt;
    },
    async close() {
      active = false;
      unsubscribe();
      await commit((saved) => {
        saved.delete(answersOf(userId));
        saved.delete(answeredKey(userId));
        saved.delete(earlierKey(userId));
      }).catch(() => undefined);
    },
  };
}
