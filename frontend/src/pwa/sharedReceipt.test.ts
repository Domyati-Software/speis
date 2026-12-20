import { describe, expect, it } from "vitest";
import {
  classifySharedFiles,
  extractSharedFiles,
  MAX_SHARED_FILES,
  SHARED_TTL_MS,
  type SharedReceiptStore,
  saveSharedReceiptFiles,
  takeSharedReceiptFiles,
} from "./sharedReceipt";

function memoryStore(): SharedReceiptStore {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
    del: async (key) => {
      map.delete(key);
    },
  };
}

describe("extractSharedFiles", () => {
  it("keeps non-empty files from the files field, drops empty files and strings, and caps the count", () => {
    const form = new FormData();
    form.append("files", "plain-text");
    form.append("files", new File([], "empty.pdf", { type: "application/pdf" }));
    const first = new File(["pdf-bytes"], "ebon.pdf", { type: "application/pdf" });
    const second = new File(["img-bytes"], "photo.jpg", { type: "image/jpeg" });
    const third = new File(["img-bytes-2"], "photo2.jpg", { type: "image/jpeg" });
    form.append("files", first);
    form.append("files", second);
    form.append("files", third);
    form.append("other", new File(["ignored"], "other.pdf", { type: "application/pdf" }));

    expect(extractSharedFiles(form, 2)).toEqual([first, second]);
  });

  it("uses MAX_SHARED_FILES as the default cap", () => {
    const form = new FormData();
    for (let i = 0; i < MAX_SHARED_FILES + 5; i++) {
      form.append("files", new File([`f-${i}`], `img-${i}.jpg`, { type: "image/jpeg" }));
    }

    expect(extractSharedFiles(form)).toHaveLength(MAX_SHARED_FILES);
  });
});

describe("saveSharedReceiptFiles and takeSharedReceiptFiles", () => {
  it("returns saved files once and deletes them on consumption", async () => {
    const store = memoryStore();
    const file = new File(["pdf-bytes"], "ebon.pdf", { type: "application/pdf" });

    await saveSharedReceiptFiles([file], { now: 1_000, store });

    expect(await takeSharedReceiptFiles({ now: 2_000, store })).toEqual([file]);
    expect(await takeSharedReceiptFiles({ now: 2_000, store })).toEqual([]);
  });

  it("returns an empty array when stored files have expired past SHARED_TTL_MS", async () => {
    const store = memoryStore();
    const file = new File(["pdf-bytes"], "ebon.pdf", { type: "application/pdf" });

    await saveSharedReceiptFiles([file], { now: 10_000, store });

    expect(await takeSharedReceiptFiles({ now: 10_000 + SHARED_TTL_MS + 1, store })).toEqual([]);
  });

  it("returns an empty array when nothing is stored", async () => {
    const store = memoryStore();

    expect(await takeSharedReceiptFiles({ now: 1_000, store })).toEqual([]);
  });
});

describe("classifySharedFiles", () => {
  it("routes PDFs, single images, multiple images, and unsupported files", () => {
    const pdf = new File(["pdf"], "eBon.PDF", { type: "" });
    const img1 = new File(["a"], "one.jpg", { type: "image/jpeg" });
    const img2 = new File(["b"], "two.png", { type: "image/png" });
    const txt = new File(["hello"], "note.txt", { type: "text/plain" });

    expect(classifySharedFiles([])).toBeNull();
    expect(classifySharedFiles([pdf])).toEqual({ kind: "pdf", file: pdf });
    expect(classifySharedFiles([img1])).toEqual({ kind: "scan", file: img1 });
    expect(classifySharedFiles([img1, img2])).toEqual({ kind: "gallery", files: [img1, img2] });
    expect(classifySharedFiles([txt])).toEqual({ kind: "unsupported" });
  });
});
