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
import { applyAppBadge } from "./badge";
import { arrivedLate, type Push } from "./pushPayload";
import { refetchFailed } from "./refetch";
import { saveShare, sharedBatch } from "./sharedReceipt";

declare let self: ServiceWorkerGlobalScope;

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
registerRoute(
  ({ sameOrigin, url }) => sameOrigin && url.pathname === "/share-target",
  async ({ request }) => {
    try {
      const formData = await request.formData();
      const files = formData
        .getAll("files")
        .filter((entry): entry is File => entry instanceof File);
      const id = sharedBatch(files) ? await saveShare(files) : "invalid";
      return Response.redirect(`/open/add?shared=1&shareId=${id}`, 303);
    } catch {
      // Always redirect so the OS share sheet never hangs.
    }
    return Response.redirect("/open/add?shared=1", 303);
  },
  "POST",
);

// A new version takes over at once, and `update.ts` reloads the open pages onto it.
void self.skipWaiting();
clientsClaim();

self.addEventListener("push", (event) => {
  const push = event.data?.json() as Push | undefined;
  // A check after its window closed would ask about a shop that is over.
  if (!push || arrivedLate(push)) return;
  const tasks: Promise<unknown>[] = [
    self.registration.showNotification(push.title, {
      body: push.body,
      tag: push.tag,
      silent: push.tag.startsWith("ebon:") || undefined,
      data: { url: push.url },
      icon: "/pwa-192x192.png",
      // Android shows only the badge's shape, in white, so it is the jar without a background.
      badge: "/notification-badge.png",
    }),
  ];
  if (typeof push.badge === "number") {
    tasks.push(applyAppBadge(self.navigator, push.badge));
  }
  event.waitUntil(Promise.all(tasks));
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
