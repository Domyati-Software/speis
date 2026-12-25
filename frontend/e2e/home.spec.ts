import { expect, test } from "@playwright/test";
import { chooseLanguage, fakePush, seedLivedInHousehold, signIn } from "./support";

test("Home puts today's food within reach, then links to the shelves, shopping and report", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}`);
  const home = page.getByRole("link", { name: "Zuhause", exact: true });
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 Sachen heute aufbrauchen");
  const eat = page.getByRole("button", { name: "Aufessen · Hähnchenbrust" });
  await expect(eat).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("heading", { name: "Bald essen · 2" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Aufessen · Gouda" })).toBeHidden();
  const next = page.getByRole("button", { name: /Nächste 3 Tage.*3/ });
  await expect(next).toHaveAttribute("aria-expanded", "false");
  await next.click();
  await expect(page.getByRole("button", { name: "Trinken · Milch" })).toBeVisible();
  await next.click();
  await expect(page.getByRole("heading", { name: "Im Vorrat · 20" })).toBeVisible();
  await eat.click();
  await expect(page.getByRole("heading", { name: "Im Vorrat · 19" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Kühlschrank · 7" })).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await page.getByRole("link", { name: "Kühlschrank · 8" }).click();
  await expect(page.getByRole("button", { name: "Kühlschrank · 8" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await home.click();
  await page.getByRole("link", { name: /Einkaufsliste .*offen/ }).click();
  await expect(page).toHaveURL(`/h/${id}/shopping`);
  await home.click();
  await page.getByRole("link", { name: /^Diesen Monat.*gespart/ }).click();
  await expect(page.getByRole("heading", { name: "Eure Bilanz" })).toBeVisible();
  await page.goto(`/h/${id}/settings`);
  await expect(page.getByRole("link", { name: "Eure Bilanz & Weggeworfen" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Diesen Monat/ })).toBeHidden();
});

test("a calm Home keeps the household overview and shows a later date in Inventory", async ({
  page,
}) => {
  const id = await signIn(page);
  await seedLivedInHousehold(page, id, { urgent: false });
  await page.goto(`/h/${id}`);
  await expect(page.getByRole("heading", { name: "Heute eilt nichts" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Aufessen|Trinken) ·/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Im Vorrat · 20" })).toBeVisible();
  await page.getByRole("link", { name: /Später · Gouda/ }).click();
  await expect(page.getByRole("button", { name: "Kühlschrank · 8" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("link", { name: /^Gouda / })).toBeVisible();
});

test("English Home fits a narrow phone and shows a single offer", async ({ page }) => {
  await fakePush(page, "default");
  const id = await signIn(page);
  await seedLivedInHousehold(page, id);
  await page.goto(`/h/${id}/settings`);
  await chooseLanguage(page, "English");
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Eat soon · 2" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fridge · 8" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^This month.*saved/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Reminders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite someone" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Dismiss AI assistant suggestion" })).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
