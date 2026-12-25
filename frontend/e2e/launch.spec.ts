import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const homepage = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: "Anmelden", exact: true });
const household = (page: Page) => page.getByRole("navigation").getByText("Vorrat", { exact: true });
const account = (page: Page) => page.evaluate(() => localStorage.getItem("speis.account"));

/** Notes every page on which a frame showed the homepage's sign-in button, however briefly. */
async function homepageSightings(context: BrowserContext): Promise<string[]> {
  const sightings: string[] = [];
  await context.exposeFunction("sawHomepage", (path: string) => sightings.push(path));
  await context.addInitScript(() => {
    const look = () => {
      const button = document.querySelector('.site-bar a[href="/login"]');
      if (button?.checkVisibility({ visibilityProperty: true })) {
        (window as unknown as { sawHomepage(path: string): void }).sawHomepage(location.pathname);
      } else requestAnimationFrame(look);
    };
    look();
  });
  return sightings;
}

/** Signs in someone who is past the welcome steps and opens their household once, which stores the
 * account and the household on the device. Returns the household's id. */
async function signedIn(page: Page): Promise<string> {
  const headers = { origin: new URL(test.info().project.use.baseURL as string).origin };
  const name = `E2E ${crypto.randomUUID().slice(0, 8)}`;
  for (const response of [
    await page.request.post("/api/auth/dev-login", { headers, data: { name } }),
    await page.request.put("/api/me", { headers, data: { onboarded: true } }),
  ]) {
    expect(response.ok()).toBe(true);
  }
  await page.goto("/open/home");
  await expect(household(page)).toBeVisible();
  return new URL(page.url()).pathname.split("/")[2] as string;
}

const asInstalledApp = (page: Page) =>
  page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));

/** The pages still load, as the service worker serves them from the device in production. */
const cutConnection = (context: BrowserContext) =>
  context.route("**/api/**", (route) => route.abort("internetdisconnected"));

/** Clears the household this device keeps. The account stays. */
async function forgetHousehold(page: Page) {
  await page.goto("/impressum");
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const change = open.result.transaction("keyval", "readwrite");
          change.objectStore("keyval").clear();
          change.oncomplete = () => resolve();
        };
      }),
  );
}

for (const installed of [false, true]) {
  const where = installed ? "the installed app" : "a browser tab";

  test(`someone signed in who opens ${where} sees their household and never the homepage`, async ({
    page,
    context,
  }) => {
    const householdId = await signedIn(page);
    if (installed) await asInstalledApp(page);
    const sightings = await homepageSightings(context);
    await page.goto("/");
    await expect(page).toHaveURL(`/h/${householdId}`);
    await expect(household(page)).toBeVisible();
    expect(sightings).toEqual([]);
  });

  test(`someone signed in who opens ${where} without a connection sees their household and never the homepage`, async ({
    page,
    context,
  }) => {
    const householdId = await signedIn(page);
    if (installed) await asInstalledApp(page);
    const sightings = await homepageSightings(context);
    await cutConnection(context);
    await page.goto("/");
    await expect(page).toHaveURL(`/h/${householdId}`);
    await expect(household(page)).toBeVisible();
    expect(sightings).toEqual([]);
  });

  test(`someone who is not signed in sees the homepage in ${where}`, async ({ page }) => {
    if (installed) await asInstalledApp(page);
    await page.goto("/");
    await expect(homepage(page)).toBeVisible();
    // The page asks who is there once it runs. The answer changes nothing.
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveURL("/");
    await expect(homepage(page)).toBeVisible();
  });
}

test("the English address also skips the homepage for someone signed in", async ({
  page,
  context,
}) => {
  const householdId = await signedIn(page);
  const sightings = await homepageSightings(context);
  await page.goto("/en");
  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(household(page)).toBeVisible();
  expect(sightings).toEqual([]);
});

test("someone signed in who opens the login page never passes the homepage", async ({
  page,
  context,
}) => {
  const householdId = await signedIn(page);
  const sightings = await homepageSightings(context);
  await page.goto("/login");
  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(household(page)).toBeVisible();
  expect(sightings).toEqual([]);
});

for (const [opening, path] of [
  ["a launch", () => "/"],
  ["a link to the household", (id: string) => `/h/${id}`],
] as const) {
  test(`${opening} with no connection and nothing stored says so and opens the household once back online`, async ({
    page,
    context,
  }) => {
    const householdId = await signedIn(page);
    await forgetHousehold(page);
    const sightings = await homepageSightings(context);
    await cutConnection(context);
    await page.goto(path(householdId));
    await expect(page.getByRole("alert")).toHaveText(/Dein Haushalt konnte nicht geladen werden/);
    await expect(page.getByRole("button", { name: "Erneut versuchen" })).toBeVisible();
    await context.unroute("**/api/**");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page).toHaveURL(`/h/${householdId}`);
    await expect(household(page)).toBeVisible();
    expect(sightings).toEqual([]);
  });
}

test("a launch while the server fails asks to check the connection", async ({ page, context }) => {
  await signedIn(page);
  await forgetHousehold(page);
  await context.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toHaveText(/Prüf deine Verbindung/);
});

test("a launch that fails in the app itself does not blame the connection", async ({
  page,
  context,
}) => {
  const householdId = await signedIn(page);
  await forgetHousehold(page);
  // An answer the app cannot read makes its own code fail.
  await context.route(`**/api/households/${householdId}`, (route) => route.fulfill({ json: {} }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toHaveText(
    "Etwas ist schiefgelaufen. Lad Speis neu und versuch es nochmal.",
  );
  await context.unroute(`**/api/households/${householdId}`);
  await page.getByRole("button", { name: "Neu laden" }).click();
  await expect(household(page)).toBeVisible();
});

test("someone whose session ended reaches the login page once, and the homepage after that", async ({
  page,
  context,
}) => {
  await signedIn(page);
  expect(await account(page)).not.toBeNull();
  // The app is closed when its session ends. Left open, it would go to the login page by itself.
  await page.close();
  await context.clearCookies();
  const launch = await context.newPage();
  await launch.goto("/");
  await expect(launch).toHaveURL("/login?redirect=%2Fopen%2Fhome");
  await expect(launch.getByRole("link", { name: "Mit Google anmelden" })).toBeVisible();
  expect(await account(launch)).toBeNull();
  await launch.goto("/");
  await expect(homepage(launch)).toBeVisible();
  await launch.waitForLoadState("networkidle");
  await expect(launch).toHaveURL("/");
});

test("after signing out in one tab, the other tab opens the homepage", async ({
  page,
  context,
}) => {
  const householdId = await signedIn(page);
  const other = await context.newPage();
  await other.goto("/impressum");
  await page.goto(`/h/${householdId}/settings`);
  await page.getByRole("button", { name: "Abmelden" }).click();
  // The sign-out sends the other tab to the login page too. Opening "/" before that would race it.
  await expect(other).toHaveURL("/login");
  await other.goto("/");
  await expect(homepage(other)).toBeVisible();
  await other.waitForLoadState("networkidle");
  await expect(other).toHaveURL("/");
});

test.describe("without scripts, as a search engine reads it", () => {
  test.use({ javaScriptEnabled: false });
  test("the homepage is complete", async ({ page }) => {
    await page.goto("/");
    await expect(homepage(page)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Bon rein\.\s*Vorrat steht\./);
  });
});

test.describe("with the dark theme", () => {
  test.use({ colorScheme: "dark" });
  test("a launch is dark before the app runs", async ({ page }) => {
    // The app's own code never arrives, so what shows is the page as it was delivered.
    await page.route(
      (url) => url.pathname.startsWith("/@") || url.pathname.startsWith("/src/"),
      (route) => (route.request().resourceType() === "script" ? route.abort() : route.continue()),
    );
    await page.goto("/open/home");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(21, 26, 23)");
  });
});
