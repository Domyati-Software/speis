import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openAdd, receiptPdf } from "./support";

const ALDI_PHOTO = readFileSync(
  new URL("../../backend/tests/receipts/corpus/aldi-sued/1.jpg", import.meta.url),
);

const MILK_AND_CREAM = receiptPdf("H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B");

test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

test("desktop Auspacken shows a side-by-side receipt dropzone and imports a PDF via file picker", async ({
  page,
}) => {
  await openAdd(page);

  const panel = page.getByRole("complementary", { name: "Kassenbon einlesen" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("PDF oder Foto hierher ziehen")).toBeVisible();
  await expect(page.getByRole("button", { name: "Kamera zeigen" })).toBeHidden();
  await expect(page.getByRole("group", { name: "Häufig" })).toBeVisible();

  if (process.env.DESKTOP_AUSPACKEN_SCREENSHOT) {
    await page.screenshot({ path: process.env.DESKTOP_AUSPACKEN_SCREENSHOT });
  }

  await panel.getByLabel("Datei auswählen").setInputFiles({
    name: "rewe.pdf",
    mimeType: "application/pdf",
    buffer: MILK_AND_CREAM,
  });

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await expect(list.getByRole("checkbox", { name: "H-Milch · H-MILCH MINUS L" })).toBeChecked();
  await list.getByRole("button", { name: "2 hinzufügen" }).click();
  await expect(page.getByRole("button", { name: "2 hinzugefügt" })).toBeVisible();
});

test("desktop Auspacken imports a receipt PDF dropped onto the page", async ({ page }) => {
  await openAdd(page);
  await expect(page.getByRole("complementary", { name: "Kassenbon einlesen" })).toBeVisible();

  const bytes = [...MILK_AND_CREAM];
  await page.evaluate((fileBytes) => {
    const target = document.querySelector(".unpack-page");
    if (!target) throw new Error("missing unpack-page");
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(fileBytes)], "dropped.pdf", { type: "application/pdf" }));
    target.dispatchEvent(
      new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
    target.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
    target.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
  }, bytes);

  const list = page.getByRole("region", { name: "Kassenbon" });
  await expect(list.getByText("2 Zeilen")).toBeVisible();
  await expect(list.getByRole("checkbox", { name: "Sahne · SCHLAGSAHNE" })).toBeChecked();
});

test("desktop Auspacken opens a single photo straight to corner check without requesting the camera", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        async getUserMedia() {
          sessionStorage.cameraRequests = String(Number(sessionStorage.cameraRequests ?? 0) + 1);
          throw new DOMException("Camera denied", "NotAllowedError");
        },
      },
    });
  });

  await openAdd(page);
  const panel = page.getByRole("complementary", { name: "Kassenbon einlesen" });
  await panel.getByLabel("Datei auswählen").setInputFiles({
    name: "aldi.jpg",
    mimeType: "image/jpeg",
    buffer: ALDI_PHOTO,
  });

  const scanner = page.getByRole("dialog", { name: "Kassenbon fotografieren" });
  await expect(scanner.getByRole("heading", { name: "Ecken prüfen" })).toBeVisible();
  expect(await page.evaluate(() => Number(sessionStorage.cameraRequests ?? 0))).toBe(0);
});

test("desktop Auspacken rejects unsupported file types with a clear error", async ({ page }) => {
  await openAdd(page);
  const panel = page.getByRole("complementary", { name: "Kassenbon einlesen" });
  await panel.getByLabel("Datei auswählen").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello"),
  });

  await expect(
    page.getByRole("alert").getByText("Bitte wähle ein eBon-PDF oder Fotos vom Kassenbon."),
  ).toBeVisible();
});
