/// <reference lib="webworker" />
import {
  addPlugins,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

import { publicLanguage } from "../welcome/publicPaths";
import { applyAppBadge } from "./badge";
import { arrivedLate, isSilent, type Push } from "./pushPayload";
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

/** How long a page has to reload itself before the worker does it. */
const RELOAD_MS = 3_000;
let firstInstall = false;

/** Reloads this page, unless it has done so itself. It then has another id. */
async function reload(id: string) {
  const page = (await self.clients.get(id)) as WindowClient | undefined;
  // Firefox does not load a page again at an address with a `#`.
  await page?.navigate(page.url.replace(/#.*/, ""));
}

/**
 * No page of an earlier version may stay open, as it would go on saving in its own way. A page
 * reloads itself when a new version takes over, at the screen it shows (`update.ts`). A page of an
 * earlier version can miss that. The worker then reloads it, at the address it was opened at, which
 * is all a worker knows.
 */
async function takeOver() {
  await self.clients.claim();
  if (firstInstall) return;
  const before = await self.clients.matchAll({ type: "window" });
  // Nothing waits for this. A page loads only once the worker is active, so waiting would block both.
  setTimeout(() => {
    for (const { id } of before) reload(id).catch(() => undefined);
  }, RELOAD_MS);
}

// A new version takes over at once.
void self.skipWaiting();
self.addEventListener("install", () => {
  firstInstall = !self.registration.active;
});
self.addEventListener("activate", (event) => event.waitUntil(takeOver()));

self.addEventListener("push", (event) => {
  const push = event.data?.json() as Push | undefined;
  // A check after its window closed would ask about a shop that is over.
  if (!push || arrivedLate(push)) return;
  const tasks: Promise<unknown>[] = [
    self.registration.showNotification(push.title, {
      body: push.body,
      tag: push.tag,
      silent: isSilent(push),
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
