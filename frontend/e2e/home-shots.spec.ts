/// <reference lib="esnext.temporal" />
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  addMember,
  chooseLanguage,
  day,
  daysAgo,
  foodId,
  forward,
  fridge,
  readReceipt,
  seedLivedInHousehold,
  sendCommands,
  signIn,
} from "./support";

const SHOTS = process.env.E2E_SHOTS;
const PHONE = { width: 390, height: 844 };

/**
 * Takes `name` in light and dark once `ready` shows. A name ending in `-full` is the whole page.
 * `settled: false` is for a page that is held in the middle of a request.
 */
async function capture(page: Page, name: string, ready: Locator, { settled = true } = {}) {
  await expect(ready).toBeVisible();
  // A pointer that an earlier step left over a control would draw its hover.
  await page.mouse.move(0, 0);
  if (settled) await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  const full = name.endsWith("-full");
  const viewport = page.viewportSize();
  // Otherwise the fixed tabs sit across the middle of a full-page phone capture.
  if (full && viewport && viewport.width < 1024) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: viewport.width, height });
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    // Tabs and cards fade to the other theme. A capture in the middle of that shows both.
    await page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      await frame();
      await frame();
      const fades = document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
      await Promise.allSettled(fades.map((animation) => animation.finished));
    });
    const file = colorScheme === "dark" ? name.replace(/-(fold|full)$/, "-dark-$1") : name;
    await page.screenshot({ path: `${SHOTS}/${file}.png`, fullPage: full, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (viewport) await page.setViewportSize(viewport);
}

const person = () => `Alex ${crypto.randomUUID().slice(0, 8)}`;
const invite = (page: Page) => page.getByRole("link", { name: "Jemanden einladen", exact: true });
const trend = (page: Page) => page.getByRole("link", { name: /^(Verlauf|Trend) · / });

test.describe("screenshots of home", () => {
  test.skip(!SHOTS, "set E2E_SHOTS to a folder to take the screenshots");

  test("two people five months in, with food that presses", async ({ page, browser }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId);
    await addMember(browser, page, householdId, `Mia ${crypto.randomUUID().slice(0, 8)}`);
    await page.goto(`/h/${householdId}`);
    await capture(page, "phone-fold", trend(page));
    await capture(page, "phone-full", trend(page));
    for (const [name, width, height] of [
      ["phone-320", 320, 680],
      ["tablet", 768, 1024],
      ["laptop", 1024, 768],
      ["desktop", 1280, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await capture(page, `${name}-full`, trend(page));
    }

    await page.setViewportSize(PHONE);
    await page.goto(`/h/${householdId}/settings`);
    await chooseLanguage(page, "English");
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await capture(page, "phone-en-full", trend(page));
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "desktop-en-full", trend(page));
  });

  test("one person with nothing that presses", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId, { urgent: false });
    await page.goto(`/h/${householdId}`);
    await capture(page, "calm-phone-fold", trend(page));
    await capture(page, "calm-phone-full", trend(page));
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "calm-desktop-full", trend(page));
  });

  test("a month in which nothing has been eaten or thrown away yet", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId, { thisMonth: false });
    await page.goto(`/h/${householdId}`);
    await capture(page, "month-open-phone-full", trend(page));
  });

  test("the first day of a month, with last month's recap to share", async ({ page }) => {
    const householdId = await signIn(page, person());
    // Noon on the first, or this moment while that is still to come: the server counts the months
    // by its own clock, and nothing may happen after its now.
    const real = Temporal.Now.zonedDateTimeISO();
    const noon = real.with({ day: 1, hour: 12, minute: 0, second: 0 });
    const now = Temporal.ZonedDateTime.compare(noon, real) > 0 ? real : noon;
    await page.clock.setFixedTime(now.epochMilliseconds);
    await seedLivedInHousehold(page, householdId, { thisMonth: false, now });
    await page.goto(`/h/${householdId}`);
    const recap = page.getByRole("region", { name: /-Rückblick$/ });
    const share = recap.getByRole("button", { name: "Teilen", exact: true });
    await expect(share).toBeEnabled();
    await capture(page, "recap-phone-full", trend(page));
    await page.setViewportSize({ width: 320, height: 680 });
    await capture(page, "recap-phone-320-full", trend(page));
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "recap-desktop-full", trend(page));

    await page.setViewportSize(PHONE);
    // The router puts the page back where it last heard it scroll once the sheet is open, and it
    // hears a scroll a frame after it happened. A click in the frame of the scroll would leave
    // the top of Home behind the sheet.
    await share.scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      await frame();
      await frame();
    });
    await share.click();
    const sheet = page.getByRole("dialog", { name: "Ersparnis teilen", exact: true });
    await capture(page, "recap-share-phone-fold", sheet.getByRole("img"));
    await sheet.getByRole("button", { name: "Schließen", exact: true }).click();

    await page.goto(`/h/${householdId}/settings`);
    await chooseLanguage(page, "English");
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await capture(page, "recap-phone-en-full", trend(page));
  });

  test("an established household whose stock is empty", async ({ page }) => {
    const householdId = await signIn(page, person());
    await sendCommands(page, householdId, [
      {
        type: "add",
        food_id: await foodId(page, householdId, "Joghurt"),
        location_id: await fridge(page, householdId),
        date_kind: "best_before",
        expires_on: day(0),
        units: 1,
        unit_price_cents: 79,
      },
    ]);
    await page.reload();
    await page.getByRole("button", { name: "Aufessen · Joghurt", exact: true }).click();
    const saved = page.getByRole("link", { name: /^Größte Rettungen/ });
    await expect(saved).toBeVisible();
    // The toast about the shopping list would cover the page.
    await page.reload();
    await capture(page, "stock-empty-phone-full", saved);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "stock-empty-desktop-full", saved);
  });

  test("a basket to unpack and a receipt to look at", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId);
    await sendCommands(page, householdId, [
      { type: "shopping_check", food_id: await foodId(page, householdId, "Tomaten") },
      { type: "shopping_check", food_id: await foodId(page, householdId, "Bananen") },
    ]);
    await page.reload();
    // A receipt that was read and not added waits on Home.
    await readReceipt(page, "H-MILCH MINUS L     3,78 B", "     2 Stk x    1,89");
    await page.goto(`/h/${householdId}`);
    const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
    await capture(page, "notices-phone-fold", waiting);
    await capture(page, "notices-phone-full", waiting);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "notices-desktop-full", waiting);
  });

  test("a receipt that came by mail and waits to be looked at", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId);
    await forward(page, householdId, "H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE    0,99 B");
    await page.goto(`/h/${householdId}`);
    const receipt = page.getByRole("article", { name: "REWE-Kassenbon" });
    await capture(page, "mail-waiting-phone-fold", receipt);
    await capture(page, "mail-waiting-phone-full", receipt);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "mail-waiting-desktop-full", receipt);
  });

  test("a receipt that came by mail and was added on its own", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId);
    await sendCommands(page, householdId, [
      {
        type: "link_receipt_text",
        text: "QUARK",
        food_id: await foodId(page, householdId, "Quark"),
      },
    ]);
    await page.goto(`/h/${householdId}/settings`);
    await page.getByRole("link", { name: /^Kassenbons per E-Mail/ }).click();
    const automatic = page.getByRole("switch", { name: "Bekannte eBons automatisch hinzufügen" });
    await automatic.press("Space");
    await expect(automatic).toBeChecked();
    // The switch shows the choice before the server has it.
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/households/${householdId}`)).json()).auto_add_ebons,
      )
      .toBe(true);
    await forward(page, householdId, "QUARK     0,99 B");
    await page.goto(`/h/${householdId}`);
    const added = page
      .getByRole("article")
      .filter({ hasText: "REWE · 1 Artikel automatisch hinzugefügt" });
    await capture(page, "mail-added-phone-fold", added);
    await capture(page, "mail-added-phone-full", added);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "mail-added-desktop-full", added);
  });

  for (const [urgent, name] of [
    [true, "check-due"],
    [false, "check-due-calm"],
  ] as const) {
    test(`food nobody has confirmed for weeks, so a fridge check is due (${name})`, async ({
      page,
    }) => {
      const householdId = await signIn(page, person());
      await seedLivedInHousehold(page, householdId, { urgent });
      const location_id = await fridge(page, householdId);
      const old = async (food: string, ago: number) => ({
        type: "add",
        occurred_at: daysAgo(ago),
        food_id: await foodId(page, householdId, food),
        location_id,
        expires_on: day(20),
        date_kind: "best_before",
        units: 1,
      });
      await sendCommands(page, householdId, [await old("Frischkäse", 25), await old("Butter", 24)]);
      // On the day that presses a receipt came in as well, so the image shows the order of both.
      if (urgent) await forward(page, householdId, "H-MILCH MINUS L     1,89 B");
      await page.goto(`/h/${householdId}`);
      await capture(page, `${name}-phone-fold`, trend(page));
      await capture(page, `${name}-phone-full`, trend(page));
      await page.setViewportSize({ width: 1280, height: 900 });
      await capture(page, `${name}-desktop-full`, trend(page));
    });
  }

  test("the day of the first receipt", async ({ page }) => {
    await signIn(page, person());
    const list = await readReceipt(
      page,
      "H-MILCH MINUS L     3,78 B",
      "     2 Stk x    1,89",
      "SCHLAGSAHNE  0,99 B",
    );
    await list.getByRole("button", { name: "3 hinzufügen" }).click();
    const recap = page.getByRole("region", { name: "Dein erster Bon ist drin" });
    await expect(recap).toBeVisible();
    // The toast that offers to take the receipt back would cover the tiles.
    await expect(page.getByRole("button", { name: "Rückgängig" })).toBeHidden({ timeout: 15_000 });
    await capture(page, "first-receipt-phone-full", recap);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "first-receipt-desktop-full", recap);
  });

  test("a household that has nothing yet", async ({ page }) => {
    await signIn(page, person());
    await capture(page, "new-phone-full", invite(page));
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, "new-desktop-full", invite(page));
  });

  test("statistics that load slowly, then fail", async ({ page }) => {
    const householdId = await signIn(page, person());
    await seedLivedInHousehold(page, householdId);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/impact?*", async (route) => {
      await held;
      await route.fulfill({ status: 503 });
    });
    await page.goto(`/h/${householdId}`);
    // The held request keeps the network busy, so the page counts as whole once its last part,
    // the offer, has arrived. A capture before that measures a page that is still growing.
    await expect(invite(page)).toBeVisible();
    await capture(page, "statistics-loading-phone-full", page.locator("[aria-busy=true]"), {
      settled: false,
    });
    release();
    await capture(
      page,
      "statistics-failed-phone-full",
      page.getByRole("button", { name: "Nochmal versuchen", exact: true }),
    );
  });
});
