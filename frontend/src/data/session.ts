import type { QueryClient } from "@tanstack/react-query";
import { releasePreviousDevice } from "../pwa/push";
import { createApiData } from "./api";
import { endOutbox } from "./outbox";
import type { Speis } from "./queries";
import { createSavedAnswers, forgetOthers, outdated } from "./savedAnswers";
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
  "receiptPhoto",
]);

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
    if (previous && previous !== userId) void endOutbox(previous).catch(() => undefined);
    rememberAccount(userId);
    void releasePreviousDevice(userId).catch(() => undefined);
    // Also what an account left that signed out in an earlier version, and the old shared cache,
    // which can contain forwarding codes. Unattributed legacy edits are never sent.
    void forgetOthers(userId).catch(() => undefined);
  }
  if (!userId) return guest;

  let active = true;
  const answers = createSavedAnswers(queryClient, userId, {
    maxAge: WEEK_MS,
    skipped: nonPersistedKeys,
  });
  const data = createApiData("", {
    userId,
    active: () => active,
    answered: refresh,
    expired: () => void expire(),
  });
  const sync = createSync(data, queryClient, userId, !!me);
  await Promise.all([answers.load(), sync.load()]);
  restoreCachedMe(queryClient);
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
    window.removeEventListener("online", refresh);
    window.removeEventListener("storage", changed);
    channel?.close();
    if (lastAccount() === userId) rememberAccount(null);
    queryClient.clear();
    queryClient.setQueryData(keys.me, null);
    await Promise.all([sync.clear(disposition), answers.close()]);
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
    close: async (unsent = "discard") => {
      channel?.postMessage(userId);
      await close(unsent);
    },
  };
}
