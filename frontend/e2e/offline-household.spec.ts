import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn } from "./support";

const DAY_MS = 24 * 60 * 60 * 1000;
const milk = (page: Page) => page.getByText("Milch", { exact: true });

/** How often the app gave up on asking for the stock, as noted with the stock saved on the device.
 * Null when no stock is saved. */
const savedStock = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number | null>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const store = open.result.transaction("keyval").objectStore("keyval");
          const copy = store.get(`speis.cache.${localStorage.getItem("speis.account")}`);
          copy.onsuccess = () => {
            open.result.close();
            const { queries } = JSON.parse(
              copy.result ?? '{"clientState":{"queries":[]}}',
            ).clientState;
            const stock = queries.find((q: { queryKey: string[] }) => q.queryKey[0] === "stock");
            resolve(stock?.state.errorUpdateCount ?? null);
          };
        };
      }),
  );

/** Leaves someone with milk at home whose device saved the household and then lost the
 * connection. The pages still load, as the service worker serves them in production. */
async function savedThenCutOff(page: Page, context: BrowserContext) {
  const householdId = await signIn(page);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Milch"),
      location_id: await fridge(page, householdId),
      expires_on: day(10),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  await expect(milk(page)).toBeVisible();
  await expect.poll(() => savedStock(page)).toBe(0);
  await context.route("**/api/**", (route) => route.abort("internetdisconnected"));
}

/** Opens the household and leaves it open until its request for the stock has failed for good and the
 * device has saved again. A stock that is gone by then shows on the next launch. The page's clock
 * runs ahead through the seconds between the tries. */
async function openWithoutConnection(page: Page, path: string) {
  const before = await savedStock(page);
  await page.goto(path);
  await expect(milk(page)).toBeVisible();
  await expect
    .poll(async () => {
      await page.clock.fastForward(4_000);
      return savedStock(page);
    })
    .not.toBe(before);
}

test("the household and its stock still show on the second and third launch without a connection", async ({
  page,
  context,
}) => {
  await savedThenCutOff(page, context);
  await page.clock.install();
  for (const path of ["/open/home", "/", "/open/home"]) {
    await openWithoutConnection(page, path);
  }
});

test("a household the server has not confirmed for a week is gone, however often it was opened without a connection", async ({
  page,
  context,
}) => {
  await savedThenCutOff(page, context);
  const now = Date.now();
  await page.clock.install({ time: now + 6 * DAY_MS });
  await openWithoutConnection(page, "/open/home");
  await page.clock.setSystemTime(now + 8 * DAY_MS);
  await page.goto("/open/home");
  await expect.poll(() => savedStock(page)).toBeNull();
  await expect(milk(page)).toBeHidden();
});
