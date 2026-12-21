import { expect, test } from "@playwright/test";
import { signIn } from "./support";

const banner = "Neue Version verfügbar.";

test("a newer build offers refresh above the toolbar and can be dismissed", async ({ page }) => {
  await page.route("/version.json", (route) => route.fulfill({ json: { id: "newer" } }));
  await signIn(page);

  await expect(page.getByText(banner)).toBeVisible();
  await expect(page.getByRole("button", { name: "Neu laden" })).toBeVisible();
  const notice = page.getByRole("status").filter({ hasText: banner });
  const bottom = await notice.evaluate((node) => node.getBoundingClientRect().bottom);
  const top = await page.getByRole("banner").evaluate((node) => node.getBoundingClientRect().top);
  expect(bottom).toBeLessThanOrEqual(top);

  await page.getByRole("button", { name: "Update-Hinweis ausblenden" }).click();
  await expect(notice).toBeHidden();
  await page.getByRole("link", { name: "Auspacken oder scannen" }).click();
  await page.getByRole("button", { name: "Auspacken beenden" }).click();
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(notice).toBeHidden();
});

test("the same build on the server shows nothing", async ({ page }) => {
  // The dev server runs the build "dev".
  let asked = false;
  await page.route("/version.json", (route) => {
    asked = true;
    return route.fulfill({ json: { id: "dev" } });
  });
  await signIn(page);

  await expect.poll(() => asked).toBe(true);
  await expect(page.getByText(banner)).toHaveCount(0);
});
