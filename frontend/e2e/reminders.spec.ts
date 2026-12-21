import { expect, test } from "@playwright/test";
import { routeOnce, signIn } from "./support";

test("turning off expiry reminders for the main household takes confirmation", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page.getByRole("link", { name: /^Mitteilungen/ }).click();
  const expiry = page.getByRole("switch", { name: /Ablauferinnerungen/ });
  await expect(expiry).toBeChecked();
  const sheet = page.getByRole("dialog", {
    name: "Erinnerungen für „E2E's Zuhause“ ausschalten?",
  });
  const mute = sheet.getByRole("button", { name: "Erinnerungen ausschalten" });

  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await expect(mute).toBeDisabled();
  await expect(expiry).toBeChecked();
  await sheet.getByRole("button", { name: "Erinnerungen anlassen" }).click();
  await expect(sheet).toBeHidden();
  await expect(expiry).toBeChecked();

  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await sheet.getByRole("checkbox").check();
  await mute.click();
  await expect(expiry).not.toBeChecked();
  await expect(expiry).toBeEnabled();
  await page.reload();
  await expect(expiry).not.toBeChecked();
  await expect(page.getByRole("switch", { name: /Wenn jemand einkaufen ist/ })).toBeChecked();
  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await expect(page.getByRole("button", { name: "08:00 ändern" })).toBeVisible();
});

test("a second household is quiet until the member opts in", async ({ page }) => {
  const home = await signIn(page);
  const settings = page.getByRole("link", { name: "Haushalt und Einstellungen" });
  await settings.click();
  await page.getByRole("link", { name: /^Deine Haushalte/ }).click();
  await page.getByRole("button", { name: "Neuen Haushalt anlegen" }).click();
  await page.getByLabel("Name des Haushalts", { exact: true }).fill("Eltern");
  await page.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-f-]+$/);
  // The new household's page takes over once it has loaded; until then the link still opens Zuhause.
  await expect(page.getByTestId("home-bubble")).toContainText("Eltern");
  await settings.click();
  const reminder = page.getByRole("link", { name: /^Mitteilungen/ });
  await expect(reminder).toContainText("Ablauferinnerungen aus");
  await reminder.click();
  const expiry = page.getByRole("switch", { name: /Ablauferinnerungen.*Eltern/ });
  await expect(expiry).not.toBeChecked();
  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await expect(expiry).toBeEnabled();
  await page.reload();
  await expect(expiry).toBeChecked();
  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await expect(expiry).not.toBeChecked();
  await expect(expiry).toBeEnabled();
  await page.goto(`/h/${home}/settings/reminder`);
  await expect(page.getByRole("switch", { name: /Ablauferinnerungen.*Zuhause/ })).toBeChecked();
});

test("failed reminder edits keep the chosen time for retry", async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);
  await page.getByRole("button", { name: "08:00 ändern" }).click();
  const input = page.getByLabel("Uhrzeit wählen");
  await input.fill("12:45");
  const save = page.getByRole("button", { name: "Speichern", exact: true });
  await routeOnce(page, "**/api/me", (route) => route.fulfill({ status: 503 }));
  const failure = page.waitForResponse((response) => response.status() === 503);
  await save.click();
  await failure;
  await expect(save).toBeEnabled();
  await expect(input).toHaveValue("12:45");
  await save.click();
  await expect(page.getByRole("button", { name: "12:45 ändern" })).toBeVisible();
});
