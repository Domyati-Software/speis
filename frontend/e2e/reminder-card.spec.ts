import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, routeOnce, sendCommands, signIn, signUp, skipDemo } from "./support";

/**
 * A browser that can receive pushes without a push service: the permission prompt answers
 * `answer`, and subscribing hands out an endpoint on a reserved host that never resolves. Like a
 * real browser, it keeps the permission and the subscription across reloads.
 */
async function fakePush(page: Page, permission: NotificationPermission, answer = "granted") {
  await page.addInitScript(
    ({ permission, answer }) => {
      const kept = sessionStorage.getItem("e2e.push.permission") as NotificationPermission | null;
      const state = {
        permission: kept ?? permission,
        asked: 0,
        subscription: null as PushSubscription | null,
      };
      (window as unknown as { pushState: typeof state }).pushState = state;
      Object.defineProperty(Notification, "permission", { get: () => state.permission });
      Notification.requestPermission = async () => {
        state.asked += 1;
        state.permission = answer as NotificationPermission;
        sessionStorage.setItem("e2e.push.permission", state.permission);
        return state.permission;
      };
      const subscribed = (endpoint: string) =>
        ({
          endpoint,
          toJSON: () => ({ endpoint, keys: { p256dh: "p256dh", auth: "auth" } }),
          unsubscribe: async () => {
            state.subscription = null;
            sessionStorage.removeItem("e2e.push.endpoint");
            return true;
          },
        }) as unknown as PushSubscription;
      const saved = sessionStorage.getItem("e2e.push.endpoint");
      if (saved) state.subscription = subscribed(saved);
      const pushManager = {
        getSubscription: async () => state.subscription,
        subscribe: async () => {
          const endpoint =
            state.subscription?.endpoint ?? `https://push.invalid/e2e/${crypto.randomUUID()}`;
          sessionStorage.setItem("e2e.push.endpoint", endpoint);
          state.subscription = subscribed(endpoint);
          return state.subscription;
        },
      };
      const registration = { pushManager } as unknown as ServiceWorkerRegistration;
      Object.defineProperty(navigator.serviceWorker, "ready", {
        get: () => Promise.resolve(registration),
      });
      navigator.serviceWorker.getRegistration = async () => registration;
    },
    { permission, answer },
  );
}

const asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { pushState: { asked: number } }).pushState.asked);

const me = async (page: Page) => (await page.request.get("/api/me")).json();

/** "18. Dez." for a date `offset` days from today. */
function shortDate(offset: number): string {
  return new Intl.DateTimeFormat("de", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${day(offset)}T00:00:00Z`));
}

async function stock(page: Page, householdId: string) {
  const location = await fridge(page, householdId);
  const add = async (name: string, days: number | null) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: days === null ? null : day(days),
    date_kind: "best_before",
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Milch", 6),
    await add("Brot", 4),
    await add("Reis", null),
  ]);
}

const card = (page: Page) => page.getByRole("region", { name: "Erinnerungen" });

async function stockedHousehold(page: Page) {
  const householdId = await signIn(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(card(page)).toBeHidden();
  await stock(page, householdId);
  await page.reload();
  return householdId;
}

test("a household with dated food offers reminders, asking only on tap", async ({ page }) => {
  await fakePush(page, "default");
  await stockedHousehold(page);

  const offer = card(page);
  await expect(offer).toContainText("Bei Bedarf um 08:00 erinnern");
  await expect(offer).toContainText(`zuerst Brot am ${shortDate(4)}`);
  expect(await asked(page)).toBe(0);
  await page.screenshot({ path: test.info().outputPath("offer-de.png") });

  await offer.getByRole("button", { name: "Erinnerungen einschalten" }).click();

  await expect(offer).toContainText("Erinnerungen um 08:00 sind an");
  expect(await asked(page)).toBe(1);
  expect((await me(page)).push_devices).toBe(1);
  await page.screenshot({ path: test.info().outputPath("done-de.png") });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(card(page)).toBeHidden();
});

test("a phone that allowed reminders for another account signs up again without a prompt, and says when it could not connect", async ({
  page,
}) => {
  await fakePush(page, "granted");
  await stockedHousehold(page);
  const subscriptions = "**/api/me/push-subscriptions";
  await routeOnce(page, subscriptions, (route) => route.fulfill({ status: 503 }));

  await card(page).getByRole("button", { name: "Erinnerungen einschalten" }).click();

  await expect(card(page).getByRole("alert")).toHaveText("Nicht verbunden");
  await page.screenshot({ path: test.info().outputPath("failed-de.png") });
  expect((await me(page)).push_devices).toBe(0);
  await card(page).getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(card(page)).toContainText("Erinnerungen um 08:00 sind an");
  expect(await asked(page)).toBe(0);
  expect((await me(page)).push_devices).toBe(1);
});

test("a browser the server lost signs up again in one tap", async ({ page }) => {
  await fakePush(page, "default");
  await stockedHousehold(page);
  await card(page).getByRole("button", { name: "Erinnerungen einschalten" }).click();
  await expect(card(page)).toContainText("Erinnerungen um 08:00 sind an");
  const endpoint = await page.evaluate(
    () =>
      (window as unknown as { pushState: { subscription: PushSubscription } }).pushState
        .subscription.endpoint,
  );
  // The server forgets the phone, as when the push service answered "gone".
  await page.request.delete("/api/me/push-subscriptions", {
    headers: { origin: new URL(page.url()).origin },
    data: { endpoint },
  });
  expect((await me(page)).push_devices).toBe(0);

  await page.reload();
  await card(page).getByRole("button", { name: "Erinnerungen einschalten" }).click();

  await expect(card(page)).toContainText("Erinnerungen um 08:00 sind an");
  expect(await asked(page)).toBe(0);
  expect((await me(page)).push_devices).toBe(1);
});

test("closing the card closes it for the account", async ({ page }) => {
  await fakePush(page, "default");
  await stockedHousehold(page);
  await card(page).getByRole("button", { name: "Erinnerungsangebot schließen" }).click();
  await expect(card(page)).toBeHidden();
  await expect.poll(async () => (await me(page)).closed_prompts).toEqual(["reminder_card"]);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(card(page)).toBeHidden();
  expect(await asked(page)).toBe(0);
});

test("the card speaks English to an English account", async ({ page }) => {
  await fakePush(page, "granted");
  await stockedHousehold(page);
  await page.request.put("/api/me", {
    headers: { origin: new URL(page.url()).origin },
    data: { locale: "en" },
  });
  await page.reload();
  const offer = page.getByRole("region", { name: "Reminders" });
  await expect(offer).toContainText("Remind me when needed at 08:00");
  const [, month, date] = day(4).split("-").map(Number);
  const english = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(
    new Date(2026, (month ?? 1) - 1, date),
  );
  await expect(offer).toContainText(`Bread first on ${english}`);
  await page.screenshot({ path: test.info().outputPath("offer-en.png") });
  await routeOnce(page, "**/api/me/push-subscriptions", (route) => route.fulfill({ status: 503 }));
  await offer.getByRole("button", { name: "Turn on reminders" }).click();
  await expect(offer.getByRole("alert")).toHaveText("Not connected");
  await expect(offer.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("failed-en.png") });
});

async function invite(page: Page, householdId: string): Promise<string> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);
}

async function guestPage(browser: Browser) {
  const guest = await browser.newPage({ locale: "de-DE" });
  await fakePush(guest, "default");
  return guest;
}

test("someone new who joins a stocked household is offered reminders on arrival", async ({
  page,
  browser,
}) => {
  const householdId = await stockedHousehold(page);
  const code = await invite(page, householdId);
  const guest = await guestPage(browser);
  await signUp(guest);
  await guest.goto(`/invite/${code}`);
  await guest.getByRole("button", { name: "Beitreten" }).click();
  await skipDemo(guest);

  await expect(guest).toHaveURL(`/h/${householdId}`);
  await expect(card(guest)).toContainText(`zuerst Brot am ${shortDate(4)}`);
  await guest.screenshot({ path: test.info().outputPath("invitee-de.png") });
  await guest.close();
});

test("someone with an account who joins a second household is offered reminders once it sends them some", async ({
  page,
  browser,
}) => {
  const householdId = await stockedHousehold(page);
  const code = await invite(page, householdId);
  const guest = await guestPage(browser);
  await signIn(guest);
  await guest.goto(`/invite/${code}`);
  await guest.getByRole("button", { name: "Beitreten" }).click();

  // A second household sends no expiry reminders by default, so signing up would get none.
  await expect(guest).toHaveURL(`/h/${householdId}`);
  await expect(guest.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(card(guest)).toBeHidden();

  await guest.request.patch(`/api/households/${householdId}/membership`, {
    headers: { origin: new URL(guest.url()).origin },
    data: { notify_expiry: true },
  });
  await guest.reload();
  await expect(card(guest)).toContainText("Bei Bedarf um 08:00 erinnern");
  await guest.close();
});

test("on an iPhone in Safari, the card shows the way to the Home Screen", async ({ browser }) => {
  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const page = await phone.newPage();
  await signUp(page);
  await skipDemo(page);
  await page.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  const householdId = new URL(page.url()).pathname.split("/")[2] as string;
  await stock(page, householdId);
  await page.reload();

  await expect(card(page)).toContainText(
    "Auf dem iPhone kommen Erinnerungen nur vom Home-Bildschirm",
  );
  await expect(card(page).getByText("Tippe auf Teilen")).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Erinnerungen einschalten" })).toBeHidden();
  await page.screenshot({ path: test.info().outputPath("iphone-de.png") });
  await phone.close();
});

test("an iPhone's Home Screen app asks during welcome and says when it could not connect", async ({
  browser,
}) => {
  const phone = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  const page = await phone.newPage();
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await fakePush(page, "default");
  await signUp(page);
  await skipDemo(page);
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await routeOnce(page, "**/api/me/push-subscriptions", (route) => route.fulfill({ status: 503 }));
  await page.getByRole("button", { name: "Mitteilungen erlauben" }).click();

  await expect(page.getByRole("alert")).toHaveText("Nicht verbunden");
  await page.screenshot({ path: test.info().outputPath("welcome-failed-de.png") });
  await page.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(page.getByRole("heading", { name: "Dein Haushalt" })).toBeVisible();
  expect((await me(page)).push_devices).toBe(1);
  await phone.close();
});
