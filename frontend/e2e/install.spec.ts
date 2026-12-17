import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { signIn, signUp } from "./support";

/** What Chrome sends when Speis can be installed; `prompt()` records that it was called. */
async function offerInstall(page: Page, outcome: "accepted" | "dismissed" = "accepted") {
  await page.evaluate((outcome) => {
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: async () => {
        (window as unknown as { prompted: boolean }).prompted = true;
      },
      userChoice: Promise.resolve({ outcome }),
    });
    window.dispatchEvent(event);
  }, outcome);
}

const prompted = (page: Page) =>
  page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted === true);

async function androidPage(browser: Browser) {
  const context = await browser.newContext({ ...devices["Pixel 7"], locale: "de-DE" });
  return context.newPage();
}

test("on Android, Chrome's install prompt is the Home Screen step", async ({ browser }) => {
  const page = await androidPage(browser);
  await signUp(page);
  await offerInstall(page);
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await page.getByRole("button", { name: "Ich wohne allein" }).click();

  await expect(page.getByRole("heading", { name: "Speis installieren" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Schritt 4 von 5" })).toBeVisible();
  await page.getByRole("button", { name: "Installieren" }).click();

  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  expect(await prompted(page)).toBe(true);
  await page.context().close();
});

test("on Android without a prompt, the steps go through the browser menu", async ({ browser }) => {
  const page = await androidPage(browser);
  await signUp(page);
  await page.getByRole("button", { name: "Haushalt erstellen" }).click();
  await page.getByRole("button", { name: "Überspringen" }).click();
  await page.getByRole("button", { name: "Ich wohne allein" }).click();

  await expect(page.getByRole("heading", { name: "Speis installieren" })).toBeVisible();
  await expect(page.getByText("Öffne das ⋮-Menü")).toBeVisible();
  await expect(page.getByRole("button", { name: "Installieren" })).toBeHidden();
  await page.getByRole("button", { name: "Später, im Browser weiter" }).click();
  await expect(page.getByRole("heading", { name: "Erinnerungen zu deinen Zeiten" })).toBeVisible();
  await page.context().close();
});

test("the household screen offers Install while Chrome allows it", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  const install = page.getByRole("button", { name: /^Speis installieren/ });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(install).toBeHidden();

  await offerInstall(page, "dismissed");
  await install.click();

  expect(await prompted(page)).toBe(true);
  await expect(install).toBeHidden();
});
