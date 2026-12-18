/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core";
import {
  addPlugins,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

import { publicLanguage } from "../welcome/publicPaths";
import { refetchFailed } from "./refetch";

declare let self: ServiceWorkerGlobalScope;

/** What the server sends, as `notifications/push.py` `Push`. */
type Push = { title: string; body: string; url: string; tag: string };

addPlugins([{ fetchDidSucceed: refetchFailed }]);
precacheAndRoute(self.__WB_MANIFEST, {
  // Match Litestar even when a shared public URL has a query string or trailing slash.
  urlManipulation: ({ url }) => {
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (!publicLanguage(path)) return [];
    return [new URL(path === "/" ? "/index.html" : `${path}.html`, url)];
  },
});
cleanupOutdatedCaches();
registerRoute(
  new NavigationRoute(createHandlerBoundToURL("/app.html"), { denylist: [/^\/api\//] }),
);

// A new version takes over at once, and `update.ts` reloads the open pages onto it.
void self.skipWaiting();
clientsClaim();

self.addEventListener("push", (event) => {
  const push = event.data?.json() as Push | undefined;
  if (!push) return;
  event.waitUntil(
    self.registration.showNotification(push.title, {
      body: push.body,
      tag: push.tag,
      data: { url: push.url },
      icon: "/pwa-192x192.png",
      badge: "/pwa-192x192.png",
    }),
  );
});

/** Opens the notification's screen in a Speis window, the open one if there is one. */
async function open(url: string) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const speis = windows.find((client) => new URL(client.url).origin === self.location.origin);
  // `navigate` rejects for a window this worker does not control, so that tap opens a new one.
  const navigated =
    speis &&
    (await speis
      .focus()
      .then((w) => w.navigate(url))
      .catch(() => null));
  if (!navigated) await self.clients.openWindow(url);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data as { url?: string } | null)?.url ?? "/";
  event.waitUntil(open(url));
});
