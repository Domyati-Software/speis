import { expect, test } from "@playwright/test";
import { signIn, signUp, toHousehold } from "./support";

test("onboarding lets a new user pick their household icon", async ({ page }) => {
  await signUp(page);
  await toHousehold(page);
  await page.getByRole("button", { name: "Hunde" }).click();
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  await expect(page.getByTestId("home-bubble").locator("img").first()).toHaveAttribute(
    "src",
    "/homes/dogs.webp",
  );
});

test("a household renamed while an older account read is under way has its new name in the switcher", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const rename = async (name: string) => {
    await page.getByRole("button", { name: "Haushalt umbenennen" }).click();
    await page.getByLabel("Name des Haushalts").fill(name);
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  };
  let release = () => {};
  const renamedAgain = new Promise<void>((resolve) => {
    release = resolve;
  });
  let read = false;
  await page.route("**/api/me", async (route) => {
    if (read) return route.fallback();
    const response = await route.fetch();
    read = true;
    await renamedAgain;
    await route.fulfill({ response });
  });
  await rename("Eltern");
  await expect.poll(() => read).toBe(true);
  await rename("Berghütte");
  const older = page.waitForResponse("**/api/me");
  release();
  await (await older).finished();
  await page.getByRole("link", { name: "Zuhause", exact: true }).click();
  await page.getByTestId("home-bubble").click();
  const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
  await expect(sheet.getByText("Berghütte")).toBeVisible();
  await expect(sheet.getByText("Eltern")).toBeHidden();
});

test("swipe and tap the home bubble to swap households and pick icons", async ({ page }) => {
  const firstId = await signIn(page);
  const bubble = page.getByTestId("home-bubble");
  const settingsLink = page.getByRole("link", { name: "Haushalt und Einstellungen" });

  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cottage.webp");
  await expect(bubble).toContainText("Zuhause");

  // Open the switcher sheet and create a second household with the cabin icon.
  await bubble.click();
  const sheet = page.getByRole("dialog", { name: "Haushalt wechseln" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Neuen Haushalt anlegen" }).click();
  await sheet.getByRole("button", { name: "Hütte" }).click();
  await sheet.getByLabel("Name des Haushalts").fill("Berghütte");
  await sheet.getByRole("button", { name: "Anlegen" }).click();

  await expect(sheet).toBeHidden();
  await expect(bubble).toContainText("Berghütte");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cabin.webp");
  const secondId = new URL(page.url()).pathname.split("/")[2];
  expect(secondId).not.toBe(firstId);

  // Move to Inventory, then swipe down on the home bubble to swap back while keeping the tab.
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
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
  await expect(bubble).toContainText("Zuhause");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cottage.webp");

  // Change the current household's icon from Household settings.
  await settingsLink.click();
  await page.getByRole("button", { name: "Symbol ändern" }).click();
  const picker = page.getByRole("dialog", { name: "Symbol wählen" });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Katzen" }).click();
  await expect(picker).toBeHidden();
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/cats.webp");

  // Also edit another household's icon directly from "Your households".
  await page.getByRole("link", { name: /^Deine Haushalte/ }).click();
  await page.getByRole("button", { name: "Symbol ändern: Berghütte" }).click();
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Strand" }).click();
  await expect(picker).toBeHidden();

  // Tap the bubble to switch via the switcher sheet.
  await bubble.click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: /Berghütte/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/h/${secondId}$`));
  await expect(bubble).toContainText("Berghütte");
  await expect(bubble.locator("img").first()).toHaveAttribute("src", "/homes/beach.webp");
});
