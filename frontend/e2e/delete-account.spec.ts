import { expect, test } from "@playwright/test";
import { signIn, signUp } from "./support";

test("solo user can permanently delete their account from settings", async ({ page }) => {
  const suffix = crypto.randomUUID().slice(0, 4);
  const householdId = await signIn(page, `Anna ${suffix}`);

  await page.goto(`/h/${householdId}/settings`);
  await page.getByRole("link", { name: /^Konto löschen/ }).click();
  await expect(page).toHaveURL(`/h/${householdId}/settings/delete-account`);
  await expect(page.getByText(`anna-${suffix}@dev.localhost`)).toBeVisible();

  await page.getByRole("button", { name: "Konto löschen" }).click();
  const dialog = page.getByRole("dialog", { name: "Konto endgültig löschen?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Konto dauerhaft löschen" }).click();

  await expect(page).toHaveURL(/\/login$/);
  const status = await page.evaluate(async () => (await fetch("/api/me")).status);
  expect(status).toBe(401);
});

test("sole owner of a shared household transfers ownership to the remaining member on delete", async ({
  page,
  browser,
}) => {
  const suffix = crypto.randomUUID().slice(0, 4);
  const householdId = await signIn(page, `Anna ${suffix}`);
  const benName = `Ben ${suffix}`;

  const code = await page.evaluate(async (id) => {
    const response = await fetch(`/api/households/${id}/invites`, { method: "POST" });
    return (await response.json()).code as string;
  }, householdId);

  const benContext = await browser.newContext({ locale: "de-DE" });
  const benPage = await benContext.newPage();
  await signUp(benPage, benName);
  const joined = await benPage.evaluate(
    async (inviteCode) =>
      (await fetch(`/api/invites/${inviteCode}/accept`, { method: "POST" })).status,
    code,
  );
  expect(joined).toBe(201);

  try {
    await page.goto(`/h/${householdId}/settings/delete-account`);
    await expect(page.getByText("Verwaltung wird übergeben")).toBeVisible();
    await page.getByRole("button", { name: "Konto löschen" }).click();
    const dialog = page.getByRole("dialog", { name: "Konto endgültig löschen?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Konto dauerhaft löschen" }).click();

    await expect(page).toHaveURL(/\/login$/);
    const annaStatus = await page.evaluate(async () => (await fetch("/api/me")).status);
    expect(annaStatus).toBe(401);

    // Ben is promoted to owner and still sees the shared household.
    const benHousehold = await benPage.evaluate(async (id) => {
      const response = await fetch(`/api/households/${id}`);
      return { status: response.status, body: await response.json() };
    }, householdId);
    expect(benHousehold.status).toBe(200);
    expect(benHousehold.body.role).toBe("owner");
    expect(
      benHousehold.body.members.map((m: { display_name: string; role: string }) => [
        m.display_name,
        m.role,
      ]),
    ).toEqual([[benName, "owner"]]);
  } finally {
    await benContext.close();
  }
});
