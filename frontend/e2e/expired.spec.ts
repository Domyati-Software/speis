import { expect, test } from "@playwright/test";
import { day, foodId, fridge, sendCommands, signIn, stopClock } from "./support";
import { stopToasts } from "./toastSupport";

test("food past its date asks what happened, one item at a time", async ({ page }) => {
  await stopToasts(page);
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const location = await fridge(page, householdId);
  const add = async (name: string, days: number, dateKind: string) => ({
    type: "add",
    food_id: await foodId(page, householdId, name),
    location_id: location,
    expires_on: day(days, now),
    date_kind: dateKind,
    units: 1,
  });
  await sendCommands(page, householdId, [
    await add("Joghurt", -1, "best_before"),
    await add("Hähnchenbrust", -2, "use_by"),
    await add("Hackfleisch", -10, "use_by"),
    await add("Milch", 4, "best_before"),
  ]);
  await page.reload();

  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await expect(
    sheet.getByRole("heading", { name: "Was ist aus Hähnchenbrust geworden?" }),
  ).toBeVisible();
  await expect(sheet.getByText("Dein Datum")).toBeVisible();
  await expect(sheet.getByText("1 von 2 zu klären")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Noch gut/ })).toBeHidden();
  await expect(sheet.getByRole("button", { name: /eingefroren/ })).toBeHidden();
  await expect(sheet.getByRole("button", { name: /Datum laut Packung korrigieren/ })).toBeVisible();
  await sheet.getByRole("button", { name: /^Weg.?geworfen$/ }).click();

  await expect(sheet.getByRole("heading", { name: "Was ist aus Joghurt geworden?" })).toBeVisible();
  await expect(sheet.getByText("Dein Datum")).toBeVisible();
  await expect(sheet.getByText("2 von 2 zu klären")).toBeVisible();
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await expect(undo).toBeVisible();
  await expect
    .poll(async () => {
      const toast = await page.getByRole("status").filter({ has: undo }).boundingBox();
      const dialog = await sheet.boundingBox();
      return !!toast && !!dialog && toast.y + toast.height <= dialog.y;
    })
    .toBe(true);
  await expect(sheet.getByRole("button", { name: "Datum ändern" })).toBeVisible();
  await sheet.getByRole("button", { name: /Noch gut/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Joghurt: wir fragen in 2 Tagen nochmal")).toBeVisible();

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByText("Milch", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("Joghurt", { exact: true })).toBeVisible();
  await expect(page.getByText("Hähnchenbrust", { exact: true })).toBeHidden();
  await expect(page.getByText("Hackfleisch", { exact: true })).toBeHidden();
});

test("guessed expiry can be replaced with the real date from the package", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Joghurt"),
      location_id: location,
      expires_on: day(-1),
      date_kind: "best_before",
      estimated: true,
      units: 1,
    },
  ]);
  await page.reload();

  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await expect(sheet.getByText("~ Geschätztes Datum")).toBeVisible();
  // Three answers and one quiet link: the corrections stay folded away until asked for.
  await expect(sheet.getByRole("button", { name: /MHD eintragen/ })).toBeHidden();
  await expect(sheet.getByRole("button", { name: /zu verbrauchen bis/ })).toBeHidden();
  await sheet.getByRole("button", { name: "Steht auf der Packung etwas anderes?" }).click();
  await sheet.getByRole("button", { name: /MHD eintragen/ }).click();

  const dateSheet = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await expect(dateSheet).toBeVisible();
  await dateSheet.getByRole("button", { name: "+1 Woche" }).click();
  await dateSheet.getByRole("button", { name: /^Speichern/ }).click();

  await expect(dateSheet).toBeHidden();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Joghurt: Datum gespeichert")).toBeVisible();

  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page.getByRole("main").getByText("Joghurt", { exact: true })).toBeVisible();
  await expect(page.getByText("geschätzt", { exact: true })).toBeHidden();
});

test("guessed best-before can be corrected to use-by for the household", async ({ page }) => {
  const householdId = await signIn(page);
  const location = await fridge(page, householdId);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Joghurt"),
      location_id: location,
      expires_on: day(-1),
      date_kind: "best_before",
      estimated: true,
      units: 1,
    },
  ]);
  await page.reload();

  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await sheet.getByRole("button", { name: "Steht auf der Packung etwas anderes?" }).click();
  for (const button of await sheet.getByRole("button").all()) {
    const label = (await button.textContent()) ?? "";
    expect((await button.boundingBox())?.height, label).toBeGreaterThanOrEqual(44);
  }
  await sheet.getByRole("button", { name: /zu verbrauchen bis/ }).click();
  await expect(page.getByText(/Gemerkt: Joghurt ist/)).toBeVisible();
  await expect(sheet.getByText("Verbrauchsdatum prüfen")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Noch gut/ })).toBeHidden();
  await sheet.getByRole("button", { name: /mindestens haltbar bis/ }).click();
  await expect(page.getByText("Gemerkt: Joghurt hat ein MHD")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Noch gut/ })).toBeVisible();
});

test("a mistyped use-by date can be corrected from the pack", async ({ page }) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const location = await fridge(page, householdId);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Hackfleisch"),
      location_id: location,
      expires_on: day(-1, now),
      date_kind: "use_by",
      units: 1,
    },
  ]);
  await page.reload();
  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await sheet.getByRole("button", { name: /Datum laut Packung korrigieren/ }).click();
  const picker = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  const save = picker.getByRole("button", { name: /^Speichern/ });
  await expect(save).toBeDisabled();
  await expect(picker.getByRole("button", { name: "+2 Tage" })).toBeHidden();
  if (day(-1, now).slice(0, 7) !== day(0, now).slice(0, 7)) {
    await picker.getByRole("button", { name: /Nächster Monat/ }).click();
  }
  await picker
    .getByText(String(Number(day(0, now).slice(-2))), { exact: true })
    .filter({ visible: true })
    .click();
  await save.click();
  await expect(page.getByText("Hackfleisch: Datum gespeichert")).toBeVisible();
  await expect(sheet).toBeHidden();
});

test("ask me later keeps the prompt away for the rest of the day", async ({ page }) => {
  const householdId = await signIn(page);
  const now = await stopClock(page);
  const location = await fridge(page, householdId);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: await foodId(page, householdId, "Joghurt"),
      location_id: location,
      expires_on: day(-1, now),
      date_kind: "best_before",
      units: 1,
    },
  ]);
  await page.reload();
  const sheet = page.getByRole("dialog", { name: "Datum vorbei" });
  await sheet.getByRole("button", { name: "Später fragen" }).click();
  await expect(sheet).toBeHidden();
  await page.reload();
  await expect(page.getByText("Joghurt", { exact: true })).toBeVisible();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Aufessen · Joghurt" })).toHaveCount(0);
  await page.getByRole("button", { name: "Prüfen · Joghurt" }).click();
  await expect(sheet).toBeVisible();
});

test("the next purchase remembers the last date kind chosen for that food", async ({ page }) => {
  await signIn(page);
  const picker = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  for (const [expected, change, step] of [
    ["Mind. haltbar", "Verbrauchen bis", "+2 Tage"],
    ["Verbrauchen bis", "Mind. haltbar", "+1 Woche"],
    ["Mind. haltbar", "", ""],
  ] as const) {
    await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
    await page
      .getByRole("group", { name: "Häufig" })
      .getByRole("button", { name: "Milch" })
      .click();
    await page
      .getByRole("button", {
        name: expected === "Verbrauchen bis" ? /Zu verbrauchen bis/ : /MHD eintragen/,
      })
      .click();
    await expect(picker.getByRole("button", { name: expected, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    if (!change) break;
    await picker.getByRole("button", { name: change, exact: true }).click();
    await picker.getByRole("button", { name: step }).click();
    await picker.getByRole("button", { name: /^Speichern/ }).click();
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/commands") && r.request().method() === "POST" && r.ok(),
    );
    await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
    await page.getByRole("button", { name: "Auspacken beenden" }).click();
    await saved;
    await expect(page.getByRole("link", { name: "Auspacken oder scannen" })).toBeVisible();
    await page.reload();
  }
});
