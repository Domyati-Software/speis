import { expect, test } from "@playwright/test";
import { day, foodId, fridge, openLotDate, saveLotDate, sendCommands, signIn } from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("a typed date teaches the estimate, and Speis says what it learned", async ({ page }) => {
  const householdId = await signIn(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  const sealed = { food_id: milk, location_id: location, expires_on: day(8) };
  const opened = { food_id: milk, location_id: location, expires_on: day(3) };
  await sendCommands(page, householdId, [
    { type: "add", ...sealed, date_kind: "best_before", units: 1, estimated: true },
    { type: "add", ...opened, date_kind: "best_before", units: 1, estimated: true },
    { type: "open", lot: opened, opened_expires_on: day(3) },
  ]);

  await page.goto(`/h/${householdId}/food/${milk}`);
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  const keeps = page.getByText(/^Kühlschrank: hält sich/);
  await expect(keeps).toHaveText(
    "Kühlschrank: hält sich ~ 8 Tage · üblich für Milchprodukte & Eier",
  );
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });

  // An opened lot's date says nothing about how long a sealed pack keeps.
  await openLotDate(
    page,
    page.getByRole("article").first().getByRole("button", { name: "Datum ändern" }),
  );
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await saveLotDate(page);
  await expect(page.getByText("Milch: Datum gespeichert")).toBeVisible();
  await expect(keeps).toContainText("üblich für Milchprodukte & Eier");

  await openLotDate(
    page,
    page.getByRole("article").last().getByRole("button", { name: "Datum ändern" }),
  );
  await setDate.getByRole("button", { name: "+1 Woche" }).click();
  await saveLotDate(page);
  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 1 Woche (Kühlschrank)"),
  ).toBeVisible();
  await expect(keeps).toHaveText(
    "Kühlschrank: hält sich ~ 1 Woche · gelernt aus deinem letzten Eintrag",
  );
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/learned-food-page.png` });

  // In the app, not by reloading: a reload can restore the catalog cached before the save.
  await page.getByRole("button", { name: "Zurück" }).click();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Milch" }).click();
  await expect(
    page.getByText("Geschätzt · gelernt aus deinem letzten Eintrag · mind. haltbar"),
  ).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/learned-add-sheet.png` });
  await page.getByRole("button", { name: /MHD eintragen/ }).click();
  await expect(
    setDate.getByText(/Unsere Schätzung: ~ 1 Woche .*, gelernt aus deinem letzten Eintrag\./),
  ).toBeVisible();
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 2 Tage (Kühlschrank)"),
  ).toBeVisible();
});

test("the toast teaches the days to the date saved for part of a lot", async ({ page }) => {
  const householdId = await signIn(page);
  const [milk, location] = await Promise.all([
    foodId(page, householdId, "Milch"),
    fridge(page, householdId),
  ]);
  await sendCommands(page, householdId, [
    {
      type: "add",
      food_id: milk,
      location_id: location,
      expires_on: day(8),
      date_kind: "best_before",
      units: 2,
      estimated: true,
    },
  ]);

  await page.goto(`/h/${householdId}/food/${milk}`);
  const setDate = await openLotDate(page, page.getByRole("button", { name: "Datum ändern" }));
  await setDate.getByRole("button", { name: "Eins weniger" }).click();
  await setDate.getByRole("button", { name: "+1 Woche" }).click();
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await saveLotDate(page);

  await expect(
    page.getByText("Speis hat dazugelernt: Milch hält sich ~ 9 Tage (Kühlschrank)"),
  ).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByText("9 Tage", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  await expect(page.getByText(/^Kühlschrank: hält sich/)).toContainText("~ 9 Tage");
});

test("a catalog cached by the build before predictions is thrown away", async ({ page }) => {
  const householdId = await signIn(page);
  const milk = await foodId(page, householdId, "Milch");
  await page.goto(`/h/${householdId}/food/${milk}`);
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  const keeps = page.getByText(/^Kühlschrank: hält sich/);
  await expect(keeps).toBeVisible();

  // Rewrite the persisted cache the way the previous build left it: buster "2", predicted_days.
  await page.evaluate(async () => {
    const request = <T>(r: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const db = await request(indexedDB.open("keyval-store"));
    const store = () => db.transaction("keyval", "readwrite").objectStore("keyval");
    for (;;) {
      // Each account persists under its own key.
      const key = (await request(store().getAllKeys())).find((k) =>
        String(k).startsWith("speis.cache."),
      );
      const raw = key && (await request(store().get(key)));
      const cache = raw && JSON.parse(raw as string);
      const foods = cache?.clientState.queries.find(
        (q: { queryKey: string[] }) => q.queryKey[0] === "foods",
      );
      if (foods) {
        cache.buster = "2";
        for (const food of foods.state.data.foods) {
          food.predicted_days = {};
          delete food.predictions;
        }
        await request(store().put(JSON.stringify(cache), key));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  await page.reload();
  await page.getByRole("button", { name: /^Einstellungen/ }).click();
  await expect(keeps).toBeVisible();
});
