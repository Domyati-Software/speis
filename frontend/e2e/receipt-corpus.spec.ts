import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ApiReceipt } from "../src/data/speis";
import { openCornerCheck, readWithCorners } from "./support";

/**
 * Every single-photo receipt of the OCR corpus reads the rows of its `expected.json` after the
 * scanner has outlined and flattened it, as a photo picked from the gallery is in the app:
 * corner check, "Bon lesen" with the corners it found, then the photo route. `test_corpus.py`
 * sends the same photos to the route as they are, so only this test sees a border that cuts off
 * a line. Folders with several images are screenshots, which the app sends as they are without
 * a corner check, so they are left out. A gate: no receipt here is expected to fail.
 *
 * A border breaks whole lines, and OCR reads a flattened photo a little differently from the
 * raw one that `expected.json` pins, so rows compare by count, order, units and a close name.
 * The characters that differ are logged, not failed. The store has to be the one the folder is
 * named after: a misread name of the store can hand its rows to another store's rules.
 */

const CORPUS = new URL("../../backend/tests/receipts/corpus/", import.meta.url);
const REFUSED = new URL("../../backend/tests/receipts/refused/", import.meta.url);
const READS = fileURLToPath(new URL("../test-results/receipt-corpus/", import.meta.url));

const RECEIPTS = readdirSync(CORPUS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name }) => {
    const files = readdirSync(new URL(`${name}/`, CORPUS));
    const images = files.filter((file) => /^\d+\.(jpe?g|png)$/.test(file));
    return images.length === 1 && !files.includes("receipt.txt")
      ? [{ name, image: images[0] as string }]
      : [];
  })
  .sort((a, b) => a.name.localeCompare(b.name));

type Row = { text: string | null; name: string; units: number };

/** A name without spaces, case or accents: `MÜ11S.ZUGB` and `mu11s. zugb` fold alike. */
const fold = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, "").toUpperCase();

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (previous[j] as number) + 1,
        (current[j - 1] as number) + 1,
        (previous[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] as number;
}

/** The same printed line read twice: its folded names differ in at most a quarter of the
 * longer one's characters. */
function close(a: string, b: string): boolean {
  const [x, y] = [fold(a), fold(b)];
  return distance(x, y) * 4 <= Math.max(x.length, y.length);
}

for (const receipt of readdirSync(REFUSED).sort()) {
  test(`the photo ${receipt} is refused after its corners are found`, async ({ page }) => {
    test.setTimeout(90_000);
    const photo = readFileSync(new URL(`${receipt}/1.jpg`, REFUSED));
    const scanner = await openCornerCheck(page, photo, `receipt-corpus/${receipt}-corners`);
    const answer = await readWithCorners(page, scanner);

    expect(answer.status()).toBe(422);
    expect(await answer.json()).toMatchObject({ detail: "not_a_grocery_receipt" });
    await expect(
      page.getByText("Das sieht nicht nach einem Lebensmittel-Kassenbon aus."),
    ).toBeVisible();
  });
}

const show = ({ name, units }: Row) => `${name} ×${units}`;

for (const { name: receipt, image } of RECEIPTS) {
  test(`the corpus photo ${receipt} reads as expected after its corners are found`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const folder = new URL(`${receipt}/`, CORPUS);
    const expected = JSON.parse(readFileSync(new URL("expected.json", folder), "utf8"));
    mkdirSync(READS, { recursive: true });

    const photo = readFileSync(new URL(image, folder));
    const scanner = await openCornerCheck(page, photo, `receipt-corpus/${receipt}-corners`);
    const answer = await readWithCorners(page, scanner);
    const body = await answer.text();
    writeFileSync(`${READS}${receipt}.json`, body);

    expect(answer.status(), body).toBe(200);
    const { items, missing, store } = JSON.parse(body) as ApiReceipt;
    const rows: Row[] = items.map(({ text, name, units }) => ({ text, name, units }));
    const want = expected.rows as Row[];

    expect(store, "the store the folder is named after").toBe(receipt.split("-")[0]);
    expect(rows.map(show), "the rows read, as many as expected").toHaveLength(want.length);
    const broken: string[] = [];
    want.forEach((row, i) => {
      const read = rows[i] as Row;
      if (read.units !== row.units || !close(read.name, row.name)) {
        broken.push(`row ${i + 1}: expected ${show(row)}, read ${show(read)}`);
      } else if (read.name !== row.name || read.text !== row.text) {
        const note = `row ${i + 1}: ${row.text} | ${row.name} read as ${read.text} | ${read.name}`;
        test.info().annotations.push({ type: "ocr", description: note });
        console.log(`${receipt} ${note}`);
      }
    });
    expect(broken).toEqual([]);
    expect(missing).toEqual(expected.missing);
  });
}
