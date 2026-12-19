import { expect, test } from "@playwright/test";
import { signIn } from "./support";

test("swipe and tap the home bubble to swap households and pick icons", async ({ page }) => {
  const firstId = await signIn(page);
  const bubble = page.getByTestId("home-bubble");
  const settingsLink = page.getByRole("link", { name: "Haushalt und Einstellungen" });

  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cottage.webp");
  await expect(settingsLink).toContainText("Zuhause");

  // Open the switcher sheet and create a second household with the cabin icon.
  await bubble.click();
  const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Neuen Haushalt anlegen" }).click();
  await sheet.getByRole("button", { name: "Hütte" }).click();
  await sheet.getByLabel("Name des Haushalts").fill("Berghütte");
  await sheet.getByRole("button", { name: "Anlegen" }).click();

  await expect(sheet).toBeHidden();
  await expect(settingsLink).toContainText("Berghütte");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cabin.webp");
  const secondId = new URL(page.url()).pathname.split("/")[2];
  expect(secondId).not.toBe(firstId);

  // Move to Inventory, then swipe down on the home bubble to swap back while keeping the tab.
  await page.getByRole("link", { name: "Vorrat" }).click();
  await expect(page).toHaveURL(new RegExp(`/h/${secondId}/inventory$`));

  const box = await bubble.boundingBox();
  if (!box) throw new Error("home bubble has no bounding box");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy + 36, { steps: 6 });
  await page.mouse.up();

  await expect(page).toHaveURL(new RegExp(`/h/${firstId}/inventory$`));
  await expect(settingsLink).toContainText("Zuhause");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cottage.webp");

  // Tap the bubble to change the current household's icon and switch via tap.
  await bubble.click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Symbol ändern" }).click();
  await sheet.getByRole("button", { name: "Katzen" }).click();
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cats.webp");

  await sheet.getByRole("button", { name: /Berghütte/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/h/${secondId}/inventory$`));
  await expect(settingsLink).toContainText("Berghütte");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cabin.webp");
});
