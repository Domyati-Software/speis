import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { WEEK_MS } from "./data/savedAnswers";
import { openSession } from "./data/session";
import { listenForInstall } from "./pwa/install";
import { keepUpdated } from "./pwa/update";
import { routeTree } from "./routeTree.gen";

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
  const speis = await openSession(queryClient);

  if (!import.meta.env.SSR) {
    listenForInstall();
    keepUpdated();
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js");
    }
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
