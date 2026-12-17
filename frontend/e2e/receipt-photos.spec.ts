import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Locator, test } from "@playwright/test";
import type { ApiReceipt } from "../src/data/speis";
import { openCornerCheck, readWithCorners } from "./support";

/**
 * Real receipt photos, each picked from the gallery, read with the corners the scanner finds,
 * and checked against what the paper prints. A photo the app reads wrong today is marked
 * `wrong`: its test is expected to fail, so the suite flags the day it reads right.
 *
 * Each photo is painted over below the total (card number, terminal ID, TSE signature) and
 * carries no EXIF. Its colour profile stays: the corner check sees the photo through it, and
 * the same receipt without it can outline differently.
 */

/** A printed item line and how many of it the receipt counts. */
type Row = readonly [name: string, units?: number];

/** The receipt as a list: every bought line, deposits and empties left out. */
type Whole = { rows: readonly Row[] };
/** Only these lines are readable on the photo, so the list starts with them and the app says
 * that more were bought than it read. */
type Readable = { readable: readonly Row[] };

type Photo = { file: string; store: "aldi" | "rewe" | "other"; wrong?: string } & (
  | Whole
  | Readable
);

/** The Aldi Roßdorf receipt of 07.12.2026, 35 Artikel, Summe 105,80, shot three times. */
const ALDI_ROSSDORF: readonly Row[] = [
  ["MEERSALZSCHINKEN"],
  ["ITAL. SALAMI 100G"],
  ["HERZHAFTE EDELSAL"],
  ["IGLO SCHLEMMERF."],
  ["GARNELEN ASC NATUR", 2],
  ["GRANA P. GER. 150G"],
  ["FOL EPI XXL"],
  ["BIO HÄHN. BRUSTFIL"],
  ["SCHMAND LF 24%"],
  ["ITAL. MORTAD. 150G"],
  ["ISLÄN. RÄUCHERL."],
  ["TOPA 41G. 10X200"],
  ["BIO KOMPOSTBEUTEL"],
  ["LENOR WSP BASIS 71"],
  ["IGLO STÄBCHEN"],
  ["KRÄUTER-MIX 3"],
  ["F&G RIND ENTRECOTE"],
  ["RUSTIKALES BAGUETT"],
  ["BIO LACHS 200G"],
  ["ÄPFEL BIO 600G"],
  ["SPEISEZWIEBELN ROT"],
  ["*SHIATSU-MASS.-GER"],
  ["LAUGENSTANGE"],
  ["MINI-PACK TOMATEN"],
  ["PATROS"],
  ["BIO-SCHI/BACONW.", 2],
  ["FLAMMKUCHENTEIG"],
  ["KÜCHENHELFER"],
  ["HERTA FINESSE 100G"],
  ["FLEX.STABFEUERZEUG"],
  ["MÜLLS.ZUGB.60/120L"],
  ["DT. MARKENBUT 250G"],
  ["SPITZPAPRIKA MIX"],
];

/** The REWE Darmstadt receipt of 06.02.2026, Summe 78,28, shot twice. */
const REWE_DARMSTADT_7828: readonly Row[] = [
  ["TRAUBE"],
  ["STEAKHUEFT FR"],
  ["BIO RINDERHACK"],
  ["LEBERW. M. KALBF"],
  ["LEICHT SCHINKEN"],
  ["GEFL MORTADELLA", 2],
  ["MOZZARELLA 45%"],
  ["EXQUISA FITLINE"],
  ["FINELLO GRATINK."],
  ["FLEISCHSALAT"],
  ["ORANGE SAFT"],
  ["CLEMENT./MAND."],
  ["PAPRIKA MIX ESP"],
  ["H-MILCH MINUS L"],
  ["KNUS. JOGH. 3,8%"],
  ["HP PUD. VAN.+TOP.", 2],
  ["HP PUD. CHOC+TOP"],
  ["SCHLEFI BORDEL."],
  ["PIZZA SALAME MO"],
  ["FUSILLI NO.98"],
  ["KNUSPER SCHOKO"],
  ["DUPLO BIG PACK"],
  ["KATJES EASYLIFE"],
  ["SUPER WUMMIS"],
];

const PHOTOS: Photo[] = [
  {
    file: "aldi-sued-rossdorf-2026-12-07.jpg",
    store: "aldi",
    rows: ALDI_ROSSDORF,
    wrong:
      "Three names keep only the first OCR box (GARNELEN, GRANA P., BIO HAHN.), umlauts are lost (ISLAN., STABCHEN, APFEL), and OCR misreads SCHLENNERF. and MUL1S.",
  },
  {
    file: "rewe-frankfurt-2022-05-21.jpg",
    store: "rewe",
    rows: [["BAYR. HELL", 2], ["RHOEN. ISO SPORT"], ["FANTA ORANGE"]],
  },
  {
    file: "rewe-darmstadt-2026-03-27.jpg",
    store: "rewe",
    rows: [["ODENW. Q4 MEDIUM"], ["GEROLST. MEDIUM"], ["NATURELLE", 2], ["APFELSCHORLE PET"]],
  },
  {
    file: "dm-darmstadt-2025-12-18.jpg",
    /* dm prints names in mixed case; Speis reads every name in capitals. The last column is
     * the VAT rate, not a count. */
    store: "other",
    rows: [
      ["DENKMIT SPÜLMASC.-DEO", 2],
      ["DR.BECKMANNWASCHM.HYGREIN250ML"],
      ["MIVOLIS HAUT+HAARE TAB. 30ST"],
      ["DRBEST ATEMFR.MITTELZAHNBÜRSTE"],
      ["DR.BEST ZB PAWPATROL MILCHZAHN"],
      ["BALEA AUGENMAKEUP ENTF. ÖLHALT"],
      ["EBELIN TÜCHER BOX DESIGN"],
      ["REXONA MAX.PROT.DEO STICK B.B."],
      ["SAGROTAN SCHAUM KIRSCHBL 250ML"],
    ],
    wrong:
      "The `2x 0,95` count stays in the first name, which reads ×1, and OCR reads both 250ml as 250M1.",
  },
  {
    file: "rewe-mainz-2022-10-05.jpg",
    store: "rewe",
    readable: [["SALATBAR KLEIN"], ["ORANGE"]],
    wrong:
      "The hand covers SUMME, so the REWE photo rules find no total and call it no receipt; a REWE photo also never says how many items went unread.",
  },
  {
    file: "rewe-darmstadt-2026-07-04.jpg",
    store: "rewe",
    rows: [
      ["STEAKHUEFT FR"],
      ["ENTRECOTE"],
      ["BIO RD HUFTSTEAK"],
      ["CEVAPCICI"],
      ["MINI GEFL.BRATW"],
      ["KR.BUTTER BAG."],
      ["KR.BUTTERBAGUETT"],
      ["ZUCKERMAIS", 2],
      ["W.SUESS SCHOKO"],
      ["KALAMATA OLIVEN"],
      ["SUESSSAUER SAUCE"],
      ["FRITZ-LIMO ORANG"],
      ["POWER.MOUNTAIN B"],
    ],
    wrong:
      "The greeting's SCHÖNEN TAG and the three `Handeingabe E-Bon` weight lines read as items.",
  },
  {
    file: "rewe-darmstadt-2024-11-13.jpg",
    store: "rewe",
    rows: [["LAMM-FILET"], ["WH.TIGER GARNELE"]],
    wrong: "The `Handeingabe E-Bon  0,536 kg` weight line reads as an item, HANDEINGABE E-BON.",
  },
  {
    file: "rewe-darmstadt-2026-11.jpg",
    store: "rewe",
    rows: [["MANGOLD"], ["PARMIGIANO REG."]],
    wrong:
      "The REWE logo is cut off, so the store goes unrecognised: both items read right, but as store `other`.",
  },
  {
    file: "aldi-sued-rossdorf-2026-12-07-2.jpg",
    store: "aldi",
    rows: ALDI_ROSSDORF,
    wrong: "All 33 rows read right but one: OCR reads MÜLLS. as MÜ11S.",
  },
  {
    file: "aldi-sued-rossdorf-2026-12-07-3.jpg",
    store: "aldi",
    rows: ALDI_ROSSDORF,
    wrong:
      "The first Aldi shot at twice the size reads much the same: three names cut to the first OCR box, umlauts lost, SCHLENNERF. and MUL11S.",
  },
  {
    file: "rewe-darmstadt-2026-02-06.jpg",
    store: "rewe",
    rows: REWE_DARMSTADT_7828,
    wrong:
      "The receipt is narrow in this shot, so its small print reads badly: weight lines read as items, KNUS. JOGH. and HP PUD. CHOC are lost, HP PUD. VAN.+TOP. is cut short and H-MILCH counts ×2.",
  },
  {
    file: "rewe-darmstadt-2026-02-06-2.jpg",
    store: "rewe",
    rows: REWE_DARMSTADT_7828,
    wrong:
      "The weight lines `0,850 kg x` and `Handeingabe E-Bon` read as items, and OCR drops a period (SCHLEFI BORDEL) and reads MO as HO.",
  },
  {
    file: "rewe-darmstadt-2019-03-27.jpg",
    store: "rewe",
    rows: [["LIPTON LIME"]],
  },
  {
    file: "rewe-mainz-2019-11-02.jpg",
    store: "rewe",
    rows: [
      ["BANANE CHIQUITA"],
      ["RISPENTOMATE"],
      ["APFEL ELSTAR"],
      ["BAGUETTEBROET.", 6],
      ["DREIKORNTOAST"],
      ["WURSTSALAT"],
      ["BLATTSALAT MIX"],
      ["GURKE MINI", 6],
      ["JA! EIER BODENHA"],
      ["H-MILCH GVO-FREI"],
      ["NUTELLA"],
    ],
    wrong:
      "The corner check puts the bottom right corner mid-receipt, so its right edge cuts the price column with its `EUR` header and the photo is called no receipt.",
  },
  {
    file: "rewe-pfungstadt-2026-12-05.jpg",
    store: "rewe",
    rows: [
      ["HA-BRUSTFILET"],
      ["UNGAR. SALAMI"],
      ["HAEHNCHENSALAMI"],
      ["HAEHNCHENBRUST"],
      ["EIER FH WEISS"],
      ["H-MILCH MINUS L", 2],
      ["ALMIGHURT ERD."],
      ["YOPRO BLAUBEERE"],
      ["YOPRO STRACI"],
      ["PROTEINPUDD. SCH"],
      ["PROTEINPUDD. VAN"],
      ["BIO TK KAISERG."],
      ["LINGUINE NO.7"],
      ["SPAGHETTI NO.12", 2],
      ["FUSILLI NR.34"],
      ["W.SUESS SCHOKO"],
      ["GEROLST. MEDIUM", 2],
      ["NATURELLE", 2],
    ],
  },
];

const SHOTS = fileURLToPath(new URL("../test-results/receipt-photos/", import.meta.url));

/** A printed line as compared: the till's monospace leaves it unclear whether a word after a
 * period has a space before it, `KR.BUTTER` or `KR. BUTTER`. */
const row = (name: string, units = 1) => [name.replace(/\.\s+/g, "."), units] as const;
const rowsRead = (receipt: ApiReceipt) => receipt.items.map(({ name, units }) => row(name, units));
const rowsPrinted = (rows: readonly Row[]) => rows.map(([name, units]) => row(name, units));

const CORNERS = ["oben links", "oben rechts", "unten rechts", "unten links"];

/** Where the corner check put the receipt's corners, as fractions of the photo. */
async function corners(scanner: Locator) {
  const photo = await scanner.locator("image").boundingBox();
  if (!photo) throw new Error("no photo");
  const at = async (corner: string) => {
    const box = await scanner.getByRole("button", { name: `Ecke ${corner}` }).boundingBox();
    if (!box) throw new Error(`no corner ${corner}`);
    const x = (box.x + box.width / 2 - photo.x) / photo.width;
    const y = (box.y + box.height / 2 - photo.y) / photo.height;
    return [corner, [+x.toFixed(2), +y.toFixed(2)]] as const;
  };
  return Object.fromEntries(await Promise.all(CORNERS.map(at)));
}

for (const { file, wrong, ...expected } of PHOTOS) {
  const name = file.replace(/\.jpg$/, "");
  test(`the receipt photo ${name} reads as printed`, async ({ page }) => {
    test.fail(wrong !== undefined, wrong);
    test.setTimeout(90_000);
    mkdirSync(SHOTS, { recursive: true });
    const photo = readFileSync(new URL(`receipt-photos/${file}`, import.meta.url));
    const scanner = await openCornerCheck(page, photo, `${SHOTS}${name}-corners.png`);
    const quad = await corners(scanner);
    const answer = await readWithCorners(page, scanner);
    const read = answer.ok() ? ((await answer.json()) as ApiReceipt) : null;

    const list = page.getByRole("region", { name: "Kassenbon" });
    if (read) {
      await expect(list.getByText(/^\d+ Zeilen?$/)).toBeVisible();
      const notFood = list.getByRole("button", { name: /^Kein Lebensmittel · \d+$/ });
      if (await notFood.isVisible()) await notFood.click();
    } else {
      await expect(page.getByRole("alert").or(page.getByRole("status")).first()).toBeVisible();
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}${name}-result.png`, fullPage: true });
    writeFileSync(
      `${SHOTS}${name}.json`,
      JSON.stringify(
        { quad, status: answer.status(), read: read ?? (await answer.text()) },
        null,
        1,
      ),
    );

    expect(read?.store).toBe(expected.store);
    if (!read) return;
    if ("rows" in expected) {
      expect(rowsRead(read)).toEqual(rowsPrinted(expected.rows));
      await expect(list.getByText(new RegExp(`^${read.items.length} Zeilen?$`))).toBeVisible();
      for (const item of read.items) await expect(list.getByText(item.name).first()).toBeVisible();
    } else {
      expect(rowsRead(read).slice(0, expected.readable.length)).toEqual(
        rowsPrinted(expected.readable),
      );
      await expect(list.getByRole("status")).toBeVisible();
    }
  });
}
