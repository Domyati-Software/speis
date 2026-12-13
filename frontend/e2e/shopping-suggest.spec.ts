import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./support";

async function openShopping(page: Page) {
  await signIn(page);
  await page.getByRole("link", { name: "Einkaufen" }).click();
  return {
    field: page.getByRole("combobox", { name: "Etwas hinzufügen" }),
    suggestions: page.getByRole("listbox", { name: "Vorschläge" }),
    // An entry's name is its label, then the initial of whoever added it.
    entry: (label: string) => page.getByRole("checkbox", { name: new RegExp(`^${label}( \\S)?$`) }),
  };
}

test("the shopping list suggests foods while typing", async ({ page }) => {
  const { field, suggestions, entry } = await openShopping(page);

  // A tap on a suggestion puts that food on the list once and leaves the field ready for the next.
  await field.fill("zwieb");
  await suggestions.getByRole("option", { name: /^Zwiebeln/ }).click();
  await expect(entry("Zwiebeln")).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(suggestions).toBeHidden();

  // A food already on the list says what a tap does.
  await field.fill("zwi");
  await expect(
    suggestions.getByRole("option", { name: /Zwiebeln.*Steht drauf · \+1/ }),
  ).toBeVisible();

  // Escape hides the suggestions, and typing brings them back.
  await field.press("Escape");
  await expect(suggestions).toBeHidden();
  await field.fill("milch");
  // The exact name comes first, then a name containing the whole word.
  await expect(suggestions.getByRole("option").nth(0)).toHaveAccessibleName("Milch");
  await expect(suggestions.getByRole("option").nth(1)).toHaveAccessibleName("H-Milch");

  // With the keyboard: the arrow picks a suggestion, Enter adds it.
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  await expect(suggestions.getByRole("option", { name: /H-Milch/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await field.press("Enter");
  await expect(entry("H-Milch")).toBeVisible();

  // ArrowUp from nothing goes to the last option, ArrowDown wraps to the first, and + adds the
  // highlighted one too.
  await field.fill("milch");
  await field.press("ArrowUp");
  await expect(suggestions.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  await expect(suggestions.getByRole("option", { name: /^H-Milch/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Zur Liste hinzufügen" }).click();
  await expect(entry("H-Milch×2")).toBeVisible();
  await expect(entry("Milch")).toBeHidden();
  await expect(field).toBeFocused();

  // Text that names no food exactly can still go on the list as written.
  await field.fill("Milch vom Bauern");
  await expect(
    suggestions.getByRole("option", { name: "„Milch vom Bauern“ so notieren" }),
  ).toBeVisible();
  await field.press("Enter");
  await expect(entry("Milch vom Bauern")).toBeVisible();
  await expect(entry("Milch")).toBeHidden();
});

test("a number in front or behind says how many to buy", async ({ page }) => {
  const { field, suggestions, entry } = await openShopping(page);

  await field.fill("2x zwieb");
  await expect(suggestions.getByRole("option", { name: /^Zwiebeln×2/ })).toBeVisible();
  await suggestions.getByRole("option", { name: /^Zwiebeln/ }).click();
  await expect(entry("Zwiebeln×2")).toBeVisible();

  await field.fill("Eier 3x");
  await field.press("Enter");
  await expect(entry("Eier×3")).toBeVisible();

  await field.fill("2 Zwiebeln");
  await field.press("Enter");
  await expect(entry("Zwiebeln×4")).toBeVisible();
});

test("a food in the basket goes back on the list with a tap", async ({ page }) => {
  // The catalog arrives only after Zwiebeln is typed, as on a slow phone. The entry is still the
  // food, not a note that only reads the same.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/households\/[^/]+\/foods$/, async (route) => {
    await held;
    await route.continue();
  });
  const { field, suggestions, entry } = await openShopping(page);

  await field.fill("Zwiebeln");
  await field.press("Enter");
  release();
  await entry("Zwiebeln").click();
  await expect(entry("Zwiebeln")).toBeChecked();

  await field.fill("zwi");
  const option = suggestions.getByRole("option", {
    name: /Zwiebeln.*Im Korb · zurück auf die Liste/,
  });
  await option.click();
  await expect(entry("Zwiebeln×2")).not.toBeChecked();
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a tap on a suggestion adds it and keeps the keyboard up", async ({ page }) => {
    const { field, suggestions, entry } = await openShopping(page);
    await field.tap();
    await field.pressSequentially("zwieb");
    await suggestions.getByRole("option", { name: /^Zwiebeln/ }).tap();
    await expect(entry("Zwiebeln")).toBeVisible();
    await expect(field).toBeFocused();

    await field.pressSequentially("eier");
    await page.getByRole("button", { name: "Zur Liste hinzufügen" }).tap();
    await expect(entry("Eier")).toBeVisible();
    await expect(field).toBeFocused();
  });
});
