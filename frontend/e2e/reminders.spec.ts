import { expect, test } from "@playwright/test";
import { routeOnce, signIn } from "./support";

test("turning off expiry reminders for the main household takes confirmation", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Haushalt und Einstellungen" }).click();
  await page.getByRole("link", { name: /^Mitteilungen/ }).click();
  const expiry = page.getByRole("switch", { name: /Ablauferinnerungen/ });
  await expect(expiry).toBeChecked();
  const sheet = page.getByRole("dialog", {
    name: "Ablauferinnerungen für „E2E's Zuhause“ ausschalten?",
  });
  const mute = sheet.getByRole("button", { name: "Ablauferinnerungen ausschalten" });

  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await expect(mute).toBeDisabled();
  await expect(expiry).toBeChecked();
  await sheet.getByRole("button", { name: "Ablauferinnerungen anlassen" }).click();
  await expect(sheet).toBeHidden();
  await expect(expiry).toBeChecked();

  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  await sheet.getByRole("checkbox").check();
  await mute.click();
  await expect(expiry).not.toBeChecked();
  await expect(expiry).toBeEnabled();
  await page.reload();
  await expect(expiry).not.toBeChecked();
  await expect(page.getByRole("switch", { name: /Kühlschrank-Check/ })).toBeChecked();
  await expect(page.getByRole("switch", { name: /Wenn jemand einkaufen ist/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "08:00 ändern" })).toBeVisible();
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
  await expect(reminder).toContainText("Kühlschrank-Check um 08:00");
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

test("toggling fridge check independently updates schedule, hub summary, and persists", async ({
  page,
}) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);
  const expiry = page.getByRole("switch", { name: /Ablauferinnerungen/ });
  const check = page.getByRole("switch", { name: /Kühlschrank-Check/ });
  const trips = page.getByRole("switch", { name: /Wenn jemand einkaufen ist/ });
  const timeBtn = page.getByRole("button", { name: "08:00 ändern" });

  await expect(expiry).toBeChecked();
  await expect(check).toBeChecked();
  await expect(timeBtn).toBeVisible();

  // Mute expiry on main -> check stays on, schedule stays visible, hub shows check-only summary.
  await page.getByText("Ablauferinnerungen", { exact: true }).click();
  const sheet = page.getByRole("dialog", {
    name: "Ablauferinnerungen für „E2E's Zuhause“ ausschalten?",
  });
  await sheet.getByRole("checkbox").check();
  await sheet.getByRole("button", { name: "Ablauferinnerungen ausschalten" }).click();
  await expect(expiry).not.toBeChecked();
  await expect(check).toBeChecked();
  await expect(timeBtn).toBeVisible();

  await page.goto(`/h/${home}/settings`);
  await expect(page.getByRole("link", { name: /^Mitteilungen/ })).toContainText(
    "Kühlschrank-Check um 08:00",
  );

  // Turn off check -> freezer reminder is still on, so schedule stays visible and hub names it.
  await page.getByRole("link", { name: /^Mitteilungen/ }).click();
  await page.getByText("Kühlschrank-Check", { exact: true }).click();
  await expect(check).not.toBeChecked();
  await expect(timeBtn).toBeVisible();
  await expect(trips).toBeChecked();

  await page.goto(`/h/${home}/settings`);
  await expect(page.getByRole("link", { name: /^Mitteilungen/ })).toContainText(
    "Gefrierfach-Erinnerung um 08:00",
  );

  // Turn off freezer too -> schedule disappears, trips unchanged, persists across reload, hub shows off.
  await page.getByRole("link", { name: /^Mitteilungen/ }).click();
  const freezer = page.getByRole("switch", { name: /Gefrierfach-Erinnerung/ });
  await expect(freezer).toBeChecked();
  await page.getByText("Gefrierfach-Erinnerung", { exact: true }).click();
  await expect(freezer).not.toBeChecked();
  await expect(timeBtn).toBeHidden();
  await expect(trips).toBeChecked();

  await page.reload();
  await expect(expiry).not.toBeChecked();
  await expect(check).not.toBeChecked();
  await expect(freezer).not.toBeChecked();
  await expect(trips).toBeChecked();
  await expect(timeBtn).toBeHidden();

  await page.goto(`/h/${home}/settings`);
  await expect(page.getByRole("link", { name: /^Mitteilungen/ })).toContainText(
    "Geplante Erinnerungen aus",
  );

  // Re-enable check alone -> schedule returns without confirmation and persists across reload.
  await page.getByRole("link", { name: /^Mitteilungen/ }).click();
  await page.getByText("Kühlschrank-Check", { exact: true }).click();
  await expect(check).toBeChecked();
  await expect(timeBtn).toBeVisible();
  await page.reload();
  await expect(expiry).not.toBeChecked();
  await expect(check).toBeChecked();
  await expect(freezer).not.toBeChecked();
  await expect(timeBtn).toBeVisible();
});

test("freezer reminder toggle, presets, and custom values persist across reload", async ({
  page,
}) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);
  const freezer = page.getByRole("switch", { name: /Gefrierfach-Erinnerung/ });
  const check = page.getByRole("switch", { name: /Kühlschrank-Check/ });

  await expect(freezer).toBeChecked();
  await expect(page.getByRole("button", { name: "3 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "30 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Pick presets first and verify reload persistence.
  await page.getByRole("button", { name: "6 Monate", exact: true }).click();
  await expect(page.getByRole("button", { name: "6 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "14 Tage", exact: true }).click();
  await expect(page.getByRole("button", { name: "14 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  await expect(page.getByRole("button", { name: "6 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "14 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Enter custom threshold (4 months) and custom cadence (21 days) and verify reload persistence.
  const customButtons = page.getByRole("button", { name: "Andere", exact: true });
  await customButtons.first().click();
  await page.getByLabel("Eigene Monate im Gefrierfach (1–24)").fill("4");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "4 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByRole("button", { name: "Andere", exact: true }).click();
  await page.getByLabel("Eigener Abstand in Tagen (1–365)").fill("21");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "21 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  await expect(page.getByRole("button", { name: "4 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "21 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Toggling freezer off hides sub-rows without touching fridge check.
  await page.getByText("Gefrierfach-Erinnerung", { exact: true }).click();
  await expect(freezer).not.toBeChecked();
  await expect(check).toBeChecked();
  await expect(page.getByText("Erinnern nach", { exact: true })).toBeHidden();
  await page.reload();
  await expect(freezer).not.toBeChecked();
  await expect(check).toBeChecked();
});
