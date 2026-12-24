import { expect, type Page, test } from "@playwright/test";
import { openAdd, receiptPdf } from "./support";

function upload(page: Page, ...lines: string[]) {
  return page.getByLabel("Kassenbon einlesen").setInputFiles({
    name: "ebon.pdf",
    mimeType: "application/pdf",
    buffer: receiptPdf(...lines),
  });
}

test("a household's first receipt gets one recap on Eat soon that asks for nothing", async ({
  page,
}) => {
  const householdId = await openAdd(page);
  await upload(page, "H-MILCH MINUS L     3,78 B", "     2 Stk x    1,89", "SCHLAGSAHNE  0,99 B");
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "3 hinzufügen" }).click();

  await expect(page).toHaveURL(`/h/${householdId}`);
  const recap = page.getByRole("region", { name: "Dein erster Bon ist drin" });
  await expect(recap.getByText("3 Teile sind jetzt im Vorrat.")).toBeVisible();
  await expect(recap.getByRole("listitem")).toHaveText(["Vorratskammer2", "Kühlschrank1"]);
  await expect(recap.getByText(/^Zuerst dran: Sahne · SCHLAGSAHNE, /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Rückgängig" })).toBeVisible();

  // Nothing has to be closed: the next tap goes where it points, and the recap is gone after.
  await page.getByRole("link", { name: "Vorrat", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}/inventory`);
  await page.getByRole("link", { name: "Bald essen", exact: true }).click();
  await expect(page).toHaveURL(`/h/${householdId}`);
  await expect(page.getByRole("link", { name: /^Sahne/ })).toBeVisible();
  await expect(recap).toBeHidden();

  // Every later receipt stays as it was.
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await upload(page, "BIO EIER 10ER       2,99 B");
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();
  await expect(recap).toBeHidden();
});

test("taking a first receipt back takes its recap along, and the next receipt is the first again", async ({
  page,
}) => {
  await openAdd(page);
  await upload(page, "SCHLAGSAHNE  0,99 B");
  const list = page.getByRole("region", { name: "Kassenbon" });
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  const recap = page.getByRole("region", { name: "Dein erster Bon ist drin" });
  await expect(recap).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(recap).toBeHidden();

  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await upload(page, "BIO EIER 10ER       2,99 B");
  await list.getByRole("button", { name: "1 hinzufügen" }).click();
  await expect(recap.getByText("1 Teil ist jetzt im Vorrat.")).toBeVisible();

  await recap.getByRole("button", { name: "Hinweis schließen" }).click();
  await expect(recap).toBeHidden();
});
