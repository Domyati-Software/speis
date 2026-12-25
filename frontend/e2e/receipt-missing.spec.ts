import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { ApiReceipt } from "../src/data/speis";
import { openAdd, openGallery, readWithCorners, settledShot } from "./support";

/** A receipt photo with one of its lines painted over, so the count or total it prints is more
 * than what can be read. `line` has its corners, in fractions of the photo. */
type Unreadable = {
  photo: string;
  line: [x: number, y: number][];
  paper: string;
};

/** A creased SPAR receipt, still tilted once the scanner cut it out, without its ketchup. */
const CREASED: Unreadable = {
  photo: "spar-innsbruck",
  line: [
    [0.13, 0.338],
    [0.7, 0.336],
    [0.7, 0.3515],
    [0.13, 0.353],
  ],
  paper: "rgb(179 163 150)",
};
/** An Aldi receipt without its feta. */
const ALDI: Unreadable = {
  photo: "aldi-sued",
  line: [
    [0.3783, 0.6849],
    [0.6729, 0.6802],
    [0.6729, 0.7048],
    [0.3783, 0.7063],
  ],
  paper: "rgb(205 180 140)",
};

async function paintedOver(page: Page, { photo, line, paper }: Unreadable): Promise<Buffer> {
  const jpeg = readFileSync(
    new URL(`../../backend/tests/receipts/corpus/${photo}/1.jpg`, import.meta.url),
  );
  const painted = await page.evaluate(
    async ({ base64, line, paper }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes]));
      const { width, height } = image;
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      context.fillStyle = paper;
      context.beginPath();
      for (const [x, y] of line) context.lineTo(x * width, y * height);
      context.fill();
      return canvas.toDataURL("image/jpeg", 0.92).split(",")[1] ?? "";
    },
    { base64: jpeg.toString("base64"), line, paper },
  );
  return Buffer.from(painted, "base64");
}

/** Reads the photo with the corners as found, and returns the open review and what was read. */
async function read(page: Page, unreadable: Unreadable) {
  await openGallery(page, await paintedOver(page, unreadable));
  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  const receipt = (await (await readWithCorners(page, scanner)).json()) as ApiReceipt;
  const review = page.getByRole("region", { name: "Kassenbon", exact: true });
  await expect(review.getByText(/^\d+ Zeilen$/)).toBeVisible();
  return { review, receipt };
}

/** The outlines on the photo, which only a line that was read has. */
const outlines = (review: Locator) => review.locator("svg [role=button]");
const photo = (review: Locator) => review.getByRole("img", { name: "Bon-Foto 1" });

async function shots(page: Page, name: string) {
  if (!process.env.E2E_SHOTS) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settledShot(page, `${name}-${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function swipe(page: Page, from: [number, number], to: [number, number]) {
  const touch = await page.context().newCDPSession(page);
  const at = ([x, y]: [number, number]) => [{ x, y }];
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(to) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("a creased receipt photo with missing items highlights tilted lines along the paper", async ({
  page,
}) => {
  await openAdd(page);
  const { review, receipt } = await read(page, CREASED);

  const list = review.getByRole("button", { name: "Liste", exact: true });
  const photoTab = review.getByRole("button", { name: "Foto", exact: true });
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(review.getByText(/^Artikel für 0,\d\d\s€ fehlen\.$/)).toBeVisible();
  await shots(page, "list-notice");

  await review.getByRole("button", { name: "Bon-Foto prüfen" }).click();
  await expect(photoTab).toHaveAttribute("aria-pressed", "true");
  await expect(photo(review)).toBeVisible();
  await expect(outlines(review)).toHaveCount(receipt.items.filter((item) => item.boxes).length);
  const [first] = receipt.items.flatMap((item) => item.boxes ?? []);
  const [left, right] = first?.corners ?? [];
  // The paper is tilted, and the outline follows it.
  expect(Math.abs((right?.[1] ?? 0) - (left?.[1] ?? 0))).toBeGreaterThan(0.001);
  await shots(page, "photo");

  const blur = review.getByRole("button", { name: "Gelesenes ausblenden" });
  await blur.click();
  await expect(blur).toHaveAttribute("aria-pressed", "true");
  await shots(page, "photo-blur");
  await blur.click();

  // An outline opens with the keyboard too, and says and changes what its line became.
  const line = outlines(review).nth(1);
  await line.focus();
  await page.keyboard.press("Enter");
  await expect(line).toHaveAttribute("aria-pressed", "true");
  const name = receipt.items.filter((item) => item.boxes)[1]?.name ?? "";
  const detail = review.getByRole("region", { name });
  await expect(detail.getByRole("button", { name: "Kein Lebensmittel" })).toBeVisible();
  // The line stays in view above its detail.
  const [mark, card] = [await line.boundingBox(), await detail.boundingBox()];
  expect((mark?.y ?? 0) + (mark?.height ?? 0)).toBeLessThan(card?.y ?? 0);
  await shots(page, "photo-selected");
  await detail.getByRole("button", { name: "Kein Lebensmittel" }).click();
  await detail.getByRole("button", { name: "Ist ein Lebensmittel" }).click();
  await detail.getByRole("button", { name: "Schließen" }).click();
  await expect(detail).toBeHidden();
});

test("missing items are added beside the photo, and adding the receipt asks while some are missing", async ({
  page,
}) => {
  await openAdd(page);
  const { review, receipt } = await read(page, ALDI);
  expect(receipt.missing).toEqual({ type: "items_missing", count: 1 });
  await expect(review.getByText("1 Artikel auf dem Bon wurde nicht gelesen.")).toBeVisible();
  // What still needs a food has its own question, which is not the one asked here.
  for (;;) {
    const open = review.getByRole("button", { name: "Kein Lebensmittel", exact: true });
    if ((await open.count()) === 0) break;
    await open.first().click();
  }

  await review.getByRole("button", { name: /^\d+ hinzufügen$/ }).click();
  const incomplete = page.getByRole("dialog", { name: "Kassenbon unvollständig" });
  await expect(incomplete).toBeVisible();
  await shots(page, "incomplete");
  await incomplete.getByRole("button", { name: "Zurück zum Kassenbon" }).click();

  await review.getByRole("button", { name: "Foto", exact: true }).click();
  const addMissing = review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" });
  await addMissing.click();
  const search = page.getByRole("dialog", { name: "Fehlenden Artikel hinzufügen" });
  await expect(search).toBeVisible();
  await expect(photo(review)).toBeInViewport();
  await shots(page, "add-missing");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(addMissing).toBeFocused();

  await addMissing.click();
  await search.getByRole("searchbox").fill("Feta");
  await search.getByRole("button", { name: /^Feta/ }).first().click();
  await expect(search).toBeHidden();
  await expect(review.getByText(/nicht gelesen/)).toHaveCount(0);

  await review.getByRole("button", { name: "Liste", exact: true }).click();
  const added = review.getByRole("checkbox", { name: "Feta · Von Hand hinzugefügt" });
  await expect(added).toBeChecked();
  await added.scrollIntoViewIfNeeded();
  await shots(page, "list-added-by-hand");
  // Nothing is missing any more, so the receipt is added without a question.
  await review.getByRole("button", { name: /^\d+ hinzufügen$/ }).click();
  await expect(review).toBeHidden();
  await expect(page.getByText(/\d+ Teile dazu/)).toBeVisible();
});

test("a swipe to the side switches between list and photo, and one from the edge or down does not", async ({
  page,
}) => {
  await openAdd(page);
  const { review } = await read(page, ALDI);
  const photoTab = review.getByRole("button", { name: "Foto", exact: true });

  await swipe(page, [300, 500], [260, 300]);
  await swipe(page, [385, 500], [200, 500]);
  await expect(photoTab).toHaveAttribute("aria-pressed", "false");
  await swipe(page, [300, 500], [120, 510]);
  await expect(photoTab).toHaveAttribute("aria-pressed", "true");
  await expect(photo(review)).toBeVisible();
  await swipe(page, [100, 500], [300, 510]);
  await expect(photoTab).toHaveAttribute("aria-pressed", "false");
  await expect(photo(review)).toBeHidden();
});

test("a receipt kept for later opens with its photo again, on which the missing item is found", async ({
  page,
}) => {
  const householdId = await openAdd(page);
  const { review, receipt } = await read(page, ALDI);
  await review.getByRole("button", { name: "Später prüfen" }).click();
  await expect(review).toBeHidden();
  await page.reload();

  const asked: string[] = [];
  let failing = true;
  let held: (() => void) | undefined;
  await page.route("**/receipts/waiting/*/photos/*", async (route) => {
    asked.push(route.request().url());
    if (!failing) return route.fallback();
    await new Promise<void>((resolve) => {
      held = resolve;
    });
    await route.abort();
  });
  const waiting = page.getByRole("region", { name: "Kassenbons zum Ansehen" });
  await waiting.getByRole("button", { name: "Ansehen" }).click();
  await expect(review.getByText("1 Artikel auf dem Bon wurde nicht gelesen.")).toBeVisible();
  expect(asked).toEqual([]);

  await review.getByRole("button", { name: "Bon-Foto prüfen" }).click();
  await expect(review.getByText("Foto wird geladen …")).toBeVisible();
  await expect.poll(() => held !== undefined).toBe(true);
  await shots(page, "reopened-loading");
  // Every try fails until the member asks again.
  const giveUp = setInterval(() => held?.(), 50);
  await expect(review.getByRole("alert")).toHaveText("Das Foto konnte nicht geladen werden.");
  clearInterval(giveUp);
  const blur = review.getByRole("button", { name: "Gelesenes ausblenden" });
  await expect(blur).toBeHidden();
  await shots(page, "reopened-error");
  // Adding what is missing does not wait for the photo.
  await expect(review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" })).toBeEnabled();
  failing = false;
  await review.getByRole("button", { name: "Erneut versuchen" }).click();

  await expect(photo(review)).toBeVisible();
  await expect(outlines(review)).toHaveCount(receipt.items.filter((item) => item.boxes).length);
  await expect
    .poll(() => photo(review).evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(500);
  await expect(blur).toBeVisible();
  await shots(page, "reopened-photo");

  await review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" }).click();
  const search = page.getByRole("dialog", { name: "Fehlenden Artikel hinzufügen" });
  await search.getByRole("searchbox").fill("Feta");
  await search.getByRole("button", { name: /^Feta/ }).first().click();
  await review.getByRole("button", { name: /^\d+ hinzufügen$/ }).click();
  const skip = page.getByRole("dialog", { name: /ohne Lebensmittel/ });
  if (await skip.isVisible()) await skip.getByRole("button", { name: /^Trotzdem/ }).click();
  await expect(review).toBeHidden();
  await expect(page.getByText(/\d+ Teile dazu/)).toBeVisible();

  // The photo is gone with the receipt, and no copy of it stays on the phone.
  const again = asked.at(-1);
  if (!again) throw new Error("no photo was asked for");
  await expect.poll(async () => (await page.request.get(again)).status()).toBe(404);
  const stock = await (await page.request.get(`/api/households/${householdId}/stock`)).json();
  expect(stock.lots.length).toBeGreaterThan(1);
  const cached = await page.evaluate(async () => {
    const caches = await Promise.all(
      (await window.caches.keys()).map((key) => window.caches.open(key)),
    );
    const requests = (await Promise.all(caches.map((cache) => cache.keys()))).flat();
    return requests.map((request) => request.url).filter((url) => url.includes("/photos/"));
  });
  expect(cached).toEqual([]);
});
