import { expect, test } from "@playwright/test";
import { foodId, signIn } from "./support";

test("what was ticked off at the store is offered on Home and unpacked from there", async ({
  page,
}) => {
  const id = await signIn(page);
  const card = page.getByRole("link", { name: /im Korb.*Jetzt auspacken/ });
  await expect(card).toBeHidden();

  await page.getByRole("link", { name: "Einkaufen", exact: true }).click();
  const field = page.getByRole("combobox", { name: "Etwas hinzufügen" });
  await field.fill("zwieb");
  await page
    .getByRole("listbox", { name: "Vorschläge" })
    .getByRole("option", { name: /^Zwiebeln/ })
    .click();
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/commands") && (r.request().postData() ?? "").includes('"shopping_check"'),
  );
  await page.getByRole("checkbox", { name: "Zwiebeln", exact: true }).check();
  await checked;

  // Home is where the app opens once the shopping is back in the kitchen.
  await page.getByRole("link", { name: "Zuhause" }).click();
  await expect(card).toHaveAccessibleName(/1 Sache wartet im Korb/);
  await card.click();
  await page.getByRole("button", { name: "1 Teil in den Vorrat" }).click();

  const onions = await foodId(page, id, "Zwiebeln");
  const stock = async () => (await page.request.get(`/api/households/${id}/stock`)).json();
  await expect.poll(stock).toMatchObject({ lots: [{ food_id: onions }], shopping: [] });
  await page.goto(`/h/${id}`);
  await expect(
    page.getByRole("link", { name: /^Nächstes Datum Zwiebeln ~ \d{1,2}\. \S+$/ }),
  ).toBeVisible();
  await expect(card).toBeHidden();
});
