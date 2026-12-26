import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { ApiReceipt } from "../src/data/speis";
import { foodId, openAdd, openGallery, readWithCorners, settledShot } from "./support";

/** A receipt photo with one of its lines painted over, so the count or total it prints is more
 * than what can be read. `line` has its corners, in fractions of the photo. */
type Unreadable = {
  photo: string;
  line: [x: number, y: number][];
  paper: string;
};

/** A creased SPAR receipt, still tilted once the scanner cut it out, without its rolls. */
const CREASED: Unreadable = {
  photo: "spar-innsbruck",
  line: [
    [0.13, 0.3523],
    [0.7, 0.3515],
    [0.7, 0.361],
    [0.13, 0.3626],
  ],
  paper: "rgb(179 163 150)",
};
/** The same receipt with every line readable. */
const COMPLETE: Unreadable = { ...CREASED, line: [] };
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

function printedAt(y: number): ApiReceipt["items"][number]["boxes"] {
  const corners = [
    [0.2, y],
    [0.8, y],
    [0.8, y + 0.02],
    [0.2, y + 0.02],
  ];
  return [{ page: 0, corners }];
}

/** Uploads a photo that the server reads as `answer`. */
async function readAs(page: Page, answer: ApiReceipt, button = "Bon lesen") {
  await page.route("**/receipts/photo?*", (route) => route.fulfill({ json: answer }));
  const jpeg = await paintedOver(page, COMPLETE);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name: "bon.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await page.getByRole("button", { name: button }).click();
}

/** The outlines on the photo, which only a line that was read has. */
const outlines = (review: Locator) => review.locator("svg [role=button]");
const photo = (review: Locator) => review.getByRole("img", { name: "Bon-Foto 1" });

/** The size every test starts with. */
const PHONE = { width: 390, height: 844 };

async function shots(page: Page, name: string, { narrow = false } = {}) {
  if (!process.env.E2E_SHOTS) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settledShot(page, `${name}-${colorScheme}`);
    if (!narrow) continue;
    await page.setViewportSize({ ...PHONE, width: 320 });
    await settledShot(page, `${name}-320-${colorScheme}`);
    await page.setViewportSize(PHONE);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** Nothing in the review is wider than the phone, down to the narrowest one. */
async function expectFits(page: Page, review: Locator) {
  await page.setViewportSize({ ...PHONE, width: 320 });
  const cut = await review.evaluate((root) =>
    [root, ...root.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(cut).toEqual([]);
  await page.setViewportSize(PHONE);
}

/** The answers to a line stand in one row, down to the narrowest phone. */
async function expectOneRow(page: Page, detail: Locator) {
  await page.setViewportSize({ ...PHONE, width: 320 });
  const tops = await detail
    .getByRole("button")
    .filter({ hasText: /\S/ })
    .evaluateAll((answers) => answers.map((answer) => answer.getBoundingClientRect().top));
  expect(tops.length).toBeGreaterThan(1);
  expect(new Set(tops).size).toBe(1);
  await page.setViewportSize(PHONE);
}

/** Taps where the target is, whether or not it takes the tap. */
async function tapAt(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to tap");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** The figures on the card over the list, or on the bar under the photo. */
const figures = (review: Locator) => review.getByRole("status");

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
  await expect(figures(review)).toHaveText(/^Gelesen8,12\s€Fehlt0,44\s€Summe8,56\s€$/);
  await expect(review.getByRole("listitem").filter({ hasText: "ENJOY SANDWICH" })).toContainText(
    /4,58\s€/,
  );
  await expectFits(page, review);
  await shots(page, "list-missing", { narrow: true });

  await review.getByRole("button", { name: "Bon-Foto prüfen" }).click();
  await expect(photoTab).toHaveAttribute("aria-pressed", "true");
  await expect(photo(review)).toBeVisible();
  await expect(figures(review)).toHaveText(/^0,44\s€ fehlen8,12\s€ von 8,56\s€ gelesen$/);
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
  await expect(detail).toContainText(/0,20\s€/);
  // The line stays in view above its detail.
  const [mark, card] = [await line.boundingBox(), await detail.boundingBox()];
  expect((mark?.y ?? 0) + (mark?.height ?? 0)).toBeLessThan(card?.y ?? 0);
  await expectFits(page, review);
  await expectOneRow(page, detail);
  await shots(page, "photo-selected", { narrow: true });
  await detail.getByRole("button", { name: "Kein Lebensmittel" }).click();
  await detail.getByRole("button", { name: "Ist ein Lebensmittel" }).click();
  await detail.getByRole("button", { name: "Schließen" }).click();
  await expect(detail).toBeHidden();
});

test("a receipt with nothing missing opens as the list alone, with its prices", async ({
  page,
}) => {
  await openAdd(page);
  const { review, receipt } = await read(page, COMPLETE);
  expect(receipt.missing).toBeNull();
  await expect(review.getByRole("listitem").filter({ hasText: "ENJOY SANDWICH" })).toContainText(
    /4,58\s€/,
  );
  await expect(figures(review)).toHaveCount(0);
  await expect(review.getByRole("button", { name: "Foto", exact: true })).toHaveCount(0);
  await expect(review.getByRole("button", { name: "Bon-Foto prüfen" })).toHaveCount(0);
  await expect(review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" })).toHaveCount(0);
  await shots(page, "list-complete");
});

for (const { locale, labels } of [
  {
    locale: "de",
    labels: {
      receipt: "Kassenbon",
      open: "Bon-Foto prüfen",
      read: "Bon lesen",
      edit: "Bearbeiten",
    },
  },
  {
    locale: "en",
    labels: {
      receipt: "Receipt",
      open: "Inspect receipt photo",
      read: "Read receipt",
      edit: "Edit",
    },
  },
]) {
  test(`long names and amounts fit a narrow phone in ${locale}`, async ({ page }) => {
    const householdId = await openAdd(page);
    await page.request.put("/api/me", {
      headers: { origin: new URL(page.url()).origin },
      data: { locale },
    });
    await page.reload();
    const name = "BIO-HAEHNCHENBRUSTFILETSTREIFEN MARINIERT PAPRIKA 1000G";
    const answer: ApiReceipt = {
      store: "spar",
      items: [
        {
          text: name,
          name,
          units: 12,
          unit_price_cents: 12999,
          boxes: printedAt(0.2),
          match: {
            type: "suggested",
            food_ids: [await foodId(page, householdId, "Garnelen")],
            product: null,
          },
        },
        {
          text: `${name} XQZJ`,
          name: `${name} XQZJ`,
          units: 3,
          unit_price_cents: 45999,
          boxes: printedAt(0.3),
          match: { type: "unknown", product: null },
        },
      ],
      missing: { type: "amount_missing", cents: 123456 },
      total_cents: 417441,
      waiting_id: crypto.randomUUID(),
      photos: [crypto.randomUUID()],
    };
    await readAs(page, answer, labels.read);
    const review = page.getByRole("region", { name: labels.receipt, exact: true });
    await expect(figures(review)).toBeVisible();
    await expectFits(page, review);
    await page.setViewportSize({ ...PHONE, width: 320 });
    const action = review.getByRole("button", {
      name: locale === "de" ? "Kein Lebensmittel" : "Not food",
      exact: true,
    });
    await expect(action).toBeVisible();
    expect(
      await action.evaluate((button) => {
        const text = document.createRange();
        if (!button.lastChild) return false;
        text.selectNodeContents(button.lastChild);
        return text.getClientRects().length === 1 && button.scrollWidth <= button.clientWidth;
      }),
    ).toBe(true);
    await page.setViewportSize(PHONE);
    await shots(page, `long-list-${locale}`, { narrow: true });

    await review.getByRole("button", { name: labels.open }).click();
    for (const [index, shot] of ["guessed", "needs-food"].entries()) {
      await outlines(review).nth(index).click();
      const detail = review.getByRole("region", { name: answer.items[index]?.name });
      await expect(detail).toBeVisible();
      await expectFits(page, review);
      await expectOneRow(page, detail);
      await shots(page, `long-photo-${shot}-${locale}`, { narrow: true });
    }
    await expect(review.getByRole("button", { name: labels.edit })).toHaveCount(0);
  });
}

test("missing items are added beside the photo, and adding the receipt asks while some are missing", async ({
  page,
}) => {
  await openAdd(page);
  const { review, receipt } = await read(page, ALDI);
  expect(receipt.missing).toEqual({ type: "items_missing", count: 1 });
  // Only a count is missing, so there is no amount to show as read.
  await expect(figures(review)).toHaveText(/^1 Artikel fehltSumme105,80\s€$/);
  await expect(review.getByRole("listitem").filter({ hasText: /MEERSALZSCHINKEN/i })).toContainText(
    /2,49\s€/,
  );
  await shots(page, "needs-food");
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
  await expect(figures(review)).toHaveText(/^Von Hand hinzugefügt: 1Summe 105,80\s€$/);

  await review.getByRole("button", { name: "Liste", exact: true }).click();
  const added = review.getByRole("checkbox", { name: "Feta · Von Hand hinzugefügt" });
  await expect(added).toBeChecked();
  await expect(figures(review)).toHaveText(/^Von Hand hinzugefügt: 1Summe105,80\s€$/);
  // Nothing is missing any more, so the receipt is added without a question.
  await review.getByRole("button", { name: /^\d+ hinzufügen$/ }).click();
  await expect(review).toBeHidden();
  await expect(page.getByText(/\d+ Teile dazu/)).toBeVisible();
});

test("while the search for a missing item is open, no row or outline opens, and the photo scrolls", async ({
  page,
}) => {
  const householdId = await openAdd(page);
  const food_id = await foodId(page, householdId, "Garnelen");
  await readAs(page, {
    store: "spar",
    items: [
      {
        text: "GARNELEN",
        name: "GARNELEN",
        units: 1,
        boxes: printedAt(0.1),
        match: { type: "known", food_id, variant: null },
      },
    ],
    missing: { type: "items_missing", count: 1 },
    waiting_id: crypto.randomUUID(),
    photos: [crypto.randomUUID()],
  });
  const review = page.getByRole("region", { name: "Kassenbon", exact: true });
  const addMissing = review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" });
  const search = page.getByRole("dialog", { name: "Fehlenden Artikel hinzufügen" });
  await addMissing.click();
  await tapAt(page, review.getByText("Garnelen").first());
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await search.getByRole("button", { name: "Schließen" }).click();
  await expect(addMissing).toBeFocused();

  await review.getByRole("button", { name: "Foto", exact: true }).click();
  await expect(photo(review)).toBeVisible();
  await addMissing.click();
  await tapAt(page, outlines(review));
  const top = async () => (await photo(review).boundingBox())?.y ?? 0;
  const before = await top();
  await page.mouse.wheel(0, 150);
  await expect.poll(top).toBeLessThan(before);
  await search.getByRole("button", { name: "Schließen" }).click();
  await expect(addMissing).toBeFocused();
  await expect(outlines(review)).toHaveAttribute("aria-pressed", "false");
});

test("an incomplete receipt that was added before closes without a question", async ({ page }) => {
  const householdId = await openAdd(page);
  const review = page.getByRole("region", { name: "Kassenbon", exact: true });
  const open = async () => {
    const waits = await page.request.post(`/api/households/${householdId}/receipts/waiting`, {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        store: "aldi",
        lines: [{ name: "MILCH", text: "MILCH", units: 1 }],
        missing: { type: "items_missing", count: 1 },
      },
    });
    expect(waits.ok()).toBeTruthy();
    await page.reload();
    await page
      .getByRole("region", { name: "Kassenbons zum Ansehen" })
      .getByRole("button", { name: "Ansehen" })
      .click();
    await expect(figures(review)).toHaveText("1 Artikel fehlt");
  };
  await open();
  await review.getByRole("button", { name: "1 hinzufügen" }).click();
  await page.getByRole("button", { name: "Trotzdem 1 hinzufügen" }).click();
  await expect(page.getByText("1 Teil dazu")).toBeVisible();

  await open();
  await review.getByRole("button", { name: "Fertig" }).click();
  await expect(review).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);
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
  const { review, receipt } = await read(page, CREASED);
  const card = /^Gelesen8,12\s€Fehlt0,44\s€Summe8,56\s€$/;
  await expect(figures(review)).toHaveText(card);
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
  await expect(figures(review)).toHaveText(card);

  await review.getByRole("button", { name: "Bon-Foto prüfen" }).click();
  await expect(review.getByText("Foto wird geladen …")).toBeVisible();
  await expect.poll(() => held !== undefined).toBe(true);
  // The small photo and the photo view share one download.
  expect(asked).toHaveLength(1);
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
  await review.getByRole("button", { name: "Liste", exact: true }).click();
  await expect(figures(review)).toHaveText(card);
  await shots(page, "reopened");

  await review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" }).click();
  const search = page.getByRole("dialog", { name: "Fehlenden Artikel hinzufügen" });
  await search.getByRole("searchbox").fill("Feta");
  await search.getByRole("button", { name: /^Feta/ }).first().click();
  await expect(figures(review)).toHaveText(/^Gelesen8,12\s€Von Hand hinzugefügt: 1Summe8,56\s€$/);
  await review.getByRole("button", { name: "Bon-Foto prüfen" }).scrollIntoViewIfNeeded();
  await shots(page, "list-added-by-hand");
  await review.getByRole("button", { name: "6 hinzufügen" }).click();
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

for (const [label, note, message] of [
  ["an unread price", { type: "unread_prices", count: 1 }, "1 Preis nicht lesbar"],
  [
    "a doubtful digit",
    { type: "price_mismatch", short_cents: 60 },
    "Preise ergeben 0,60 € weniger",
  ],
] as const) {
  test(`${label} offers the photo and allows adding without confirmation`, async ({ page }) => {
    const household = await openAdd(page);
    const line = { name: "MILCH", text: "MILCH", units: 1 };
    const parked = await page.request.post(`/api/households/${household}/receipts/waiting`, {
      headers: { origin: new URL(page.url()).origin },
      data: { store: "rewe", lines: [line] },
    });
    const { id } = await parked.json();
    await readAs(page, {
      store: "rewe",
      items: [
        {
          ...line,
          line_price_cents: note.type === "price_mismatch" ? 69 : null,
          boxes: printedAt(0.25),
          match: { type: "known", food_id: await foodId(page, household, "Milch"), variant: null },
        },
      ],
      total_cents: 129,
      missing: null,
      price_note: note,
      waiting_id: id,
      photos: [crypto.randomUUID()],
    });
    const review = page.getByRole("region", { name: "Kassenbon", exact: true });
    await expect(figures(review)).toHaveText(`${message}Summe1,29 €`);
    const addMissing = review.getByRole("button", { name: "Fehlenden Artikel hinzufügen" });
    await expect(addMissing).toHaveCount(0);
    await review.getByRole("button", { name: "Bon-Foto prüfen" }).click();
    await expect(photo(review)).toBeVisible();
    await expect(addMissing).toBeVisible();
    await review.getByRole("button", { name: "Liste", exact: true }).click();
    await review.getByRole("button", { name: "1 hinzufügen" }).click();
    await expect(review).toBeHidden();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}
