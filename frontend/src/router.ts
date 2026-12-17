import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { QueryClient } from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import { createRouter } from "@tanstack/react-router";
import { del, get, set } from "idb-keyval";
import { createApiData } from "./data/api";
import type { Speis } from "./data/queries";
import { createSync, keys } from "./data/sync";
import { listenForInstall } from "./pwa/install";
import { keepUpdated } from "./pwa/update";
import { routeTree } from "./routeTree.gen";
import type { Me } from "./ui/model";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        gcTime: import.meta.env.SSR ? Infinity : WEEK_MS,
        refetchOnWindowFocus: true,
      },
    },
  });
  const data = createApiData();
  const speis: Speis = { data, sync: createSync(data, queryClient) };

  if (!import.meta.env.SSR) {
    listenForInstall();
    keepUpdated();
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js");
    }
    const [, restored] = persistQueryClient({
      queryClient,
      persister: createAsyncStoragePersister({
        storage: { getItem: get, setItem: set, removeItem: del },
        key: "speis.cache",
        throttleTime: 100,
      }),
      maxAge: WEEK_MS,
      buster: "4",
      dehydrateOptions: {
        shouldDehydrateQuery: (query) =>
          query.state.status === "success" &&
          query.state.data != null &&
          query.queryKey[0] !== "invite",
      },
    });
    await Promise.all([restored.catch(() => undefined), speis.sync.load()]);
    const cachedMe = queryClient.getQueryData<
      Me | (Omit<Me, "digestTimes"> & { digestTime: string })
    >(keys.me);
    if (cachedMe && "digestTime" in cachedMe) {
      const { digestTime, ...me } = cachedMe;
      queryClient.setQueryData(keys.me, {
        ...me,
        digestTimes: [digestTime],
        households: me.households.map((h) => ({ ...h, notifyExpiry: h.isMain })),
      });
    }
    await queryClient.invalidateQueries({ queryKey: keys.me });
    speis.sync.start();
  }
  return createRouter({
    routeTree,
    context: { queryClient, speis },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: Awaited<ReturnType<typeof getRouter>>;
  }
}
