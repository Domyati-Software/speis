import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { QueryClient } from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import { del, get, update } from "idb-keyval";
import { releasePreviousDevice } from "../pwa/push";
import { createApiData } from "./api";
import type { Speis } from "./queries";
import { createSavedAnswers, outdated } from "./savedAnswers";
import type { ApiMe } from "./speis";
import { createSync, keys, restoreCachedMe } from "./sync";

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const ACCOUNT = "speis.account";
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
const cacheKey = (userId: string) => `speis.cache.${userId}`;

function lastAccount() {
  try {
    return localStorage.getItem(ACCOUNT);
  } catch {
    return null;
  }
}

function rememberAccount(id: string | null) {
  try {
    if (id) localStorage.setItem(ACCOUNT, id);
    else localStorage.removeItem(ACCOUNT);
  } catch {
    // Without device storage, only the live session is usable.
  }
}

/** Each browser session gets one identity. Only a network failure permits offline restoration. */
export async function openSession(queryClient: QueryClient): Promise<Speis> {
  const anonymous = createApiData();
  const guest = {
    data: {
      ...anonymous,
      async me() {
        // A login in another tab needs a fresh, account-bound client and outbox.
        if (await anonymous.me()) location.reload();
        return null;
      },
    },
    sync: createSync(anonymous, queryClient, null),
    close: async () => {},
  };
  if (import.meta.env.SSR) return guest;

  const previous = lastAccount();
  let me: ApiMe | null | undefined;
  try {
    me = await anonymous.me();
  } catch (error) {
    if (!(error instanceof TypeError)) return guest;
  }
  const userId = me === undefined ? previous : (me?.id ?? null);
  if (me !== undefined) {
    if (previous && previous !== userId) void del(cacheKey(previous)).catch(() => undefined);
    rememberAccount(userId);
    void releasePreviousDevice(userId).catch(() => undefined);
    // The old shared cache can contain forwarding codes. Unattributed legacy edits are never sent.
    void del("speis.cache").catch(() => undefined);
  }
  if (!userId) return guest;

  let active = true;
  // The saved copy is as old as the server's last answer. A save without a connection renews nothing.
  let answeredAt = me ? Date.now() : 0;
  const data = createApiData("", {
    userId,
    active: () => active,
    answered: () => {
      answeredAt = Date.now();
      refresh();
    },
    expired: () => void expire(),
  });
  const sync = createSync(data, queryClient, userId, !!me);
  const key = cacheKey(userId);
  const answers = createSavedAnswers(queryClient);
  const [unpersist, restored] = persistQueryClient({
    queryClient,
    persister: createAsyncStoragePersister({
      storage: {
        getItem: get,
        // One transaction reads and writes, so tabs that save at the same moment take turns.
        setItem: async (name, own) => {
          if (!active) return;
          await update<string>(name, (saved) =>
            JSON.stringify(answers.merge(saved && JSON.parse(saved), JSON.parse(own))),
          );
        },
        removeItem: del,
      },
      key,
      throttleTime: 100,
      serialize: (copy) => JSON.stringify({ ...copy, timestamp: answeredAt }),
      deserialize: (saved) => {
        const copy = JSON.parse(saved);
        answeredAt = Math.max(answeredAt, copy.timestamp);
        return copy;
      },
    }),
    maxAge: WEEK_MS,
    buster: "6",
    dehydrateOptions: {
      shouldDehydrateQuery: (query) =>
        answers.keeps(query) && !nonPersistedKeys.has(String(query.queryKey[0])),
    },
  });
  await Promise.all([restored.catch(() => undefined), sync.load()]);
  restoreCachedMe(queryClient);
  // A reload can beat the persisted catalog write after a household corrects a label.
  void queryClient.invalidateQueries({ queryKey: ["foods"] });
  if (me) sync.applyAccount(me);
  const stop = sync.start();

  // Without a connection at launch, TanStack Query never notices that one returns.
  function refresh() {
    void queryClient.refetchQueries({ type: "active", predicate: outdated });
  }
  window.addEventListener("online", refresh);

  async function close(disposition: "retain" | "discard") {
    if (!active) return;
    active = false;
    stop();
    unpersist();
    window.removeEventListener("online", refresh);
    window.removeEventListener("storage", changed);
    channel?.close();
    if (lastAccount() === userId) rememberAccount(null);
    queryClient.clear();
    queryClient.setQueryData(keys.me, null);
    await Promise.all([sync.clear(disposition), del(key).catch(() => undefined)]);
  }

  async function expire() {
    if (!active) return;
    await close("retain");
    location.replace("/login");
  }

  function changed(event: StorageEvent) {
    if (event.key === ACCOUNT && event.newValue !== userId) void expire();
  }
  const channel =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(ACCOUNT) : undefined;
  if (channel)
    channel.onmessage = (event) => {
      if (event.data === userId) void expire();
    };
  window.addEventListener("storage", changed);
  return {
    data: { ...data, me: sync.me },
    sync,
    close: async () => {
      channel?.postMessage(userId);
      await close("discard");
    },
  };
}
