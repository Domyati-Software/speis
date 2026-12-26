import { expect, test } from "@playwright/test";
import { signIn } from "./support";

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
  let lost = false;
  let read = false;
  let readBefore = () => {};
  let retried = () => {};
  const hasRead = new Promise<void>((resolve) => {
    readBefore = resolve;
  });
  const hasRetried = new Promise<void>((resolve) => {
    retried = resolve;
  });
  await page.route("**/api/me", async (route) => {
    const isChange = route.request().method() !== "GET";
    if (isChange && !lost) {
      lost = true;
      return route.fulfill({ status: 503 });
    }
    if (isChange || !lost || read) return route.fallback();
    // The app reads the account again. This read is from before the retry and arrives after it.
    read = true;
    const response = await route.fetch();
    readBefore();
    await hasRetried;
    await route.fulfill({ response });
  });
  await save.click();
  await hasRead;
  await expect(save).toBeEnabled();
  await expect(input).toHaveValue("12:45");
  await save.click();
  const chosen = page.getByRole("button", { name: "12:45 ändern" });
  await expect(chosen).toBeVisible();
  const late = page.waitForResponse(
    (response) => response.url().endsWith("/api/me") && response.request().method() === "GET",
  );
  retried();
  await (await late).finished();
  await chosen.click();
  await expect(input).toHaveValue("12:45");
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

test("configuring expiry warning days persists across reload", async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);

  const twoDays = page.getByRole("button", { name: "2 Tage vorher", exact: true });
  const sevenDays = page.getByRole("button", { name: "7 Tage vorher", exact: true });
  const onDay = page.getByRole("button", { name: "Am Ablauftag", exact: true });
  const dayAfter = page.getByRole("button", { name: "Tag danach", exact: true });

  await expect(twoDays).toHaveAttribute("aria-pressed", "true");
  await expect(onDay).toHaveAttribute("aria-pressed", "true");
  await expect(dayAfter).toHaveAttribute("aria-pressed", "true");
  await expect(sevenDays).toHaveAttribute("aria-pressed", "false");

  await sevenDays.click();
  await expect(sevenDays).toHaveAttribute("aria-pressed", "true");

  await dayAfter.click();
  await expect(dayAfter).toHaveAttribute("aria-pressed", "false");

  // Add a custom warning day (5 days before).
  await page
    .getByRole("group", { name: "Wann erinnern" })
    .getByRole("button", { name: "Andere", exact: true })
    .click();
  const custom = page.getByLabel("Tage vorher (1–30)");
  const save = page.getByRole("button", { name: "Speichern", exact: true });
  await custom.fill("31");
  await expect(page.getByRole("alert")).toHaveText("Bitte eine Zahl von 1 bis 30.");
  await expect(save).toBeDisabled();
  await custom.fill("7");
  await expect(page.getByRole("alert")).toHaveText("Dieser Tag ist schon ausgewählt.");
  await expect(save).toBeDisabled();
  // A long entry loses its zeros, never a digit that counts.
  await custom.fill("000005");
  await save.click();
  await expect(custom).toBeHidden();

  const customFive = page.getByRole("button", { name: "5 Tage vorher entfernen" });
  await expect(customFive).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(sevenDays).toHaveAttribute("aria-pressed", "true");
  await expect(twoDays).toHaveAttribute("aria-pressed", "true");
  await expect(onDay).toHaveAttribute("aria-pressed", "true");
  await expect(dayAfter).toHaveAttribute("aria-pressed", "false");
  await expect(customFive).toHaveAttribute("aria-pressed", "true");
});

test("fridge-check cadence and expiry-day bundling persist across reload", async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);

  const threeDays = page.getByRole("button", { name: "3 Tage", exact: true });
  const sevenDays = page.getByRole("button", { name: "7 Tage", exact: true });
  const custom = page
    .getByRole("group", { name: "Häufigkeit" })
    .getByRole("button", { name: "Andere", exact: true });
  const combined = page.getByRole("button", { name: "Zusammen", exact: true });
  const separate = page.getByRole("button", { name: "Getrennt", exact: true });

  await expect(sevenDays).toHaveAttribute("aria-pressed", "true");
  await expect(combined).toHaveAttribute("aria-pressed", "true");

  await threeDays.click();
  await expect(threeDays).toHaveAttribute("aria-pressed", "true");
  await separate.click();
  await expect(separate).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(threeDays).toHaveAttribute("aria-pressed", "true");
  await expect(separate).toHaveAttribute("aria-pressed", "true");

  await custom.click();
  await page.getByLabel("Alle wie viele Tage prüfen").fill("10");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("button", { name: "10 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  await expect(page.getByRole("button", { name: "10 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(separate).toHaveAttribute("aria-pressed", "true");

  // Turning fridge checks off hides the cadence and bundling controls.
  await page.getByText("Kühlschrank-Check", { exact: true }).click();
  await expect(sevenDays).toBeHidden();
  await expect(separate).toBeHidden();
});

test("receipt notification switch and automatic eBon sound mode persist across reload", async ({
  page,
}) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);
  const receipts = page.getByRole("switch", { name: /Kassenbon-Mitteilungen/ });
  const silent = page.getByRole("button", { name: "Stumm", exact: true });
  const sound = page.getByRole("button", { name: "Mit Ton", exact: true });

  await expect(receipts).toBeChecked();
  await expect(silent).toHaveAttribute("aria-pressed", "true");
  await expect(sound).toHaveAttribute("aria-pressed", "false");

  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(silent).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(receipts).toBeChecked();
  await expect(sound).toHaveAttribute("aria-pressed", "true");

  await page.getByText("Kassenbon-Mitteilungen", { exact: true }).click();
  await expect(receipts).not.toBeChecked();
  await expect(sound).toBeHidden();
  await page.reload();
  await expect(receipts).not.toBeChecked();
  await expect(sound).toBeHidden();

  await page.getByText("Kassenbon-Mitteilungen", { exact: true }).click();
  await expect(receipts).toBeChecked();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
});

test("freezer reminder toggle, presets, and custom values persist across reload", async ({
  page,
}) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/settings/reminder`);
  const freezer = page.getByRole("switch", { name: /Gefrierfach-Erinnerung/ });
  const freezerCard = page.locator("div.rounded-3xl", { has: freezer });
  const check = page.getByRole("switch", { name: /Kühlschrank-Check/ });

  await expect(freezer).toBeChecked();
  await expect(freezerCard.getByRole("button", { name: "3 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(freezerCard.getByRole("button", { name: "30 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Pick presets first and verify reload persistence.
  await freezerCard.getByRole("button", { name: "6 Monate", exact: true }).click();
  await expect(freezerCard.getByRole("button", { name: "6 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await freezerCard.getByRole("button", { name: "14 Tage", exact: true }).click();
  await expect(freezerCard.getByRole("button", { name: "14 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  await expect(freezerCard.getByRole("button", { name: "6 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(freezerCard.getByRole("button", { name: "14 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Enter custom threshold (4 months) and custom cadence (21 days) and verify reload persistence.
  const customButtons = freezerCard.getByRole("button", { name: "Andere", exact: true });
  await customButtons.first().click();
  await freezerCard.getByLabel("Eigene Monate im Gefrierfach (1–24)").fill("4");
  await freezerCard.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(freezerCard.getByRole("button", { name: "4 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await freezerCard.getByRole("button", { name: "Andere", exact: true }).click();
  await freezerCard.getByLabel("Eigener Abstand in Tagen (1–365)").fill("21");
  await freezerCard.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(freezerCard.getByRole("button", { name: "21 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  await expect(freezerCard.getByRole("button", { name: "4 Monate", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(freezerCard.getByRole("button", { name: "21 Tage", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Toggling freezer off hides sub-rows without touching fridge check.
  await page.getByText("Gefrierfach-Erinnerung", { exact: true }).click();
  await expect(freezer).not.toBeChecked();
  await expect(check).toBeChecked();
  await expect(freezerCard.getByText("Erinnern nach", { exact: true })).toBeHidden();
  await page.reload();
  await expect(freezer).not.toBeChecked();
  await expect(check).toBeChecked();
});
