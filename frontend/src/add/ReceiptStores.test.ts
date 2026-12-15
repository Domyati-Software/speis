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

  it("names a store a model read, without rules of its own", () => {
    expect(["netto", "dm", "mueller"].map(storeName)).toEqual(["Netto", "dm", "Müller"]);
  });

  it("knows no name for a store the backend does not know", () => {
    expect(storeName("other")).toBeNull();
  });
});
