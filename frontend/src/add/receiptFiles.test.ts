import { describe, expect, it } from "vitest";
import { classifyReceiptFiles, truncateFilename } from "./receiptFiles";

function fakeFile(name: string, type: string): File {
  return new File(["x"], name, { type });
}

describe("classifyReceiptFiles", () => {
  it("returns null for an empty selection", () => {
    expect(classifyReceiptFiles([])).toBeNull();
  });

  it("classifies a single PDF by MIME type or extension", () => {
    const byMime = fakeFile("ebon", "application/pdf");
    expect(classifyReceiptFiles([byMime])).toEqual({ kind: "pdf", file: byMime });

    const byExt = fakeFile("REWE-eBon.PDF", "");
    expect(classifyReceiptFiles([byExt])).toEqual({ kind: "pdf", file: byExt });
  });

  it("classifies a single image by MIME type or extension", () => {
    const byMime = fakeFile("receipt", "image/jpeg");
    expect(classifyReceiptFiles([byMime])).toEqual({ kind: "photo", file: byMime });

    const byExt = fakeFile("photo.heic", "");
    expect(classifyReceiptFiles([byExt])).toEqual({ kind: "photo", file: byExt });
  });

  it("classifies multiple images as a multi-photo receipt", () => {
    const a = fakeFile("screen-1.png", "image/png");
    const b = fakeFile("screen-2.jpg", "");
    expect(classifyReceiptFiles([a, b])).toEqual({ kind: "photos", files: [a, b] });
  });

  it("rejects unsupported files, multiple PDFs, and mixed selections", () => {
    expect(classifyReceiptFiles([fakeFile("notes.txt", "text/plain")])).toEqual({
      kind: "invalid",
    });
    expect(
      classifyReceiptFiles([
        fakeFile("a.pdf", "application/pdf"),
        fakeFile("b.pdf", "application/pdf"),
      ]),
    ).toEqual({ kind: "invalid" });
    expect(
      classifyReceiptFiles([fakeFile("a.pdf", "application/pdf"), fakeFile("b.jpg", "image/jpeg")]),
    ).toEqual({ kind: "invalid" });
  });
});

describe("truncateFilename", () => {
  it("keeps short filenames unchanged", () => {
    expect(truncateFilename("rewe-ebon.pdf")).toBe("rewe-ebon.pdf");
  });

  it("truncates long filenames in the middle while preserving the extension", () => {
    const long =
      "REWE-eBon-Filiale-4012-Darmstadt-Luisenplatz-2026-12-20-Kasse-04-Beleg-984721.pdf";
    const result = truncateFilename(long, 32);
    expect(Array.from(result).length).toBeLessThanOrEqual(32);
    expect(result).toContain("…");
    expect(result.endsWith(".pdf")).toBe(true);
    expect(result.startsWith("REWE-eBon")).toBe(true);
  });
});
