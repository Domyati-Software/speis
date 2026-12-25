import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STORES, storeLogo, storeName } from "./ReceiptStores";

describe("storeName", () => {
  it("names the stores read from a PDF and from a photo", () => {
    expect(["rewe", "aldi", "lidl", "netto", "edeka", "billa"].map(storeName)).toEqual([
      "REWE",
      "Aldi",
      "Lidl",
      "Netto",
      "EDEKA",
      "BILLA",
    ]);
  });

  it("names a store a model read, without rules of its own", () => {
    expect(["penny", "dm", "mueller"].map(storeName)).toEqual(["PENNY", "dm", "Müller"]);
  });

  it("knows no name for a store the backend does not know", () => {
    expect(storeName("other")).toBeNull();
  });
});

describe("the logos", () => {
  // A logo of another shape would change size when it arrives and push its neighbours.
  it.each(STORES)("$name holds a place of the logo's own shape", (store) => {
    const svg = readFileSync(`public${storeLogo(store)}`, "utf8").match(/<svg[^>]*>/)?.[0] ?? "";
    const size = (name: string) => Number.parseFloat(svg.match(`\\s${name}="([^"]+)"`)?.[1] ?? "");
    const [, , wide = 0, high = 0] = (svg.match(/viewBox="([^"]+)"/)?.[1] ?? "")
      .split(/[ ,]+/)
      .map(Number);
    const own = size("width") / size("height") || wide / high;
    expect(Math.abs(store.ratio - own)).toBeLessThan(0.001);
  });
});
