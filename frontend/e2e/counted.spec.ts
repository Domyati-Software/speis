import { expect, test } from "@playwright/test";
import { signIn, swipeLeft } from "./support";

const SHOTS = process.env.E2E_SHOTS;

test("eggs are added by the pack, counted by the piece, and eaten a few at a time", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Eier" }).click();

  const perPack = page.getByText("Pro Packung").locator("..");
  await expect(perPack.getByText("10", { exact: true })).toBeVisible();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Eins weniger pro Packung" }).click();
  }
  await expect(perPack.getByText("6", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Echtes Datum eintragen/ }).click();
  const setDate = page.getByRole("dialog", { name: "Was steht auf der Packung?" });
  await setDate.getByRole("button", { name: "+2 Tage" }).click();
  await setDate.getByRole("button", { name: /^Speichern/ }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1-add-sheet.png` });
  await page.getByRole("button", { name: "Hinzufügen & weiter" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();

  await expect(page.getByText("6 Stück")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-eat-soon.png` });

  await swipeLeft(page, "Eier");
  await page.getByRole("button", { name: "Gegessen" }).click();
  const sheet = page.getByRole("dialog", { name: "Was ist passiert?" });
  await expect(sheet.getByText("6 → 5")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Gegessen" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await sheet.getByRole("button", { name: "Eins weniger" }).click();
  await expect(sheet.getByText("6 → 4")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/3-how-many.png` });
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Eier ×2 gegessen")).toBeVisible();
  await expect(page.getByText("4 Stück")).toBeVisible();

  await page.getByRole("link", { name: /^Eier / }).click();
  await expect(page.getByRole("article").getByText("4 Stück")).toBeVisible();
  await expect(page.getByRole("group", { name: "Füllstand" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Geöffnet" })).toBeDisabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/4-food-page.png` });

  await page.goto(page.url().replace(/\/food\/.*/, "/add"));
  await page.getByRole("group", { name: "Häufig" }).getByRole("button", { name: "Eier" }).click();
  await expect(perPack.getByText("6", { exact: true })).toBeVisible();
});
