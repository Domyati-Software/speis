import { describe, expect, it } from "vitest";
import { storeName } from "./ReceiptStores";

describe("storeName", () => {
  it("names the stores read from a PDF and from a photo", () => {
    expect(["rewe", "aldi", "lidl", "edeka", "billa"].map(storeName)).toEqual([
      "REWE",
      "Aldi",
      "Lidl",
      "EDEKA",
      "BILLA",
    ]);
  });

  it("knows no name for a store without rules of its own", () => {
    expect(storeName("other")).toBeNull();
  });
});
