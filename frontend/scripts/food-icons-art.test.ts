import { describe, expect, it } from "vitest";
import { loadArtwork } from "./food-icons-art";

const spot = ["circle", { cx: "40", cy: "50", r: "18", fill: "#de1122", "data-part": "skin" }];
const apple = [spot];

describe("published food artwork", () => {
  it("paints a variant without changing its base", () => {
    const { drawings, variants } = loadArtwork(
      { apple },
      { "apple:green": { base: "apple", paint: { skin: { fill: "#55cc22" } } } },
    );
    expect(drawings.apple?.[0]?.[1].fill).toBe("#de1122");
    expect(variants["apple:green"]?.[0]?.[1].fill).toBe("#55cc22");
  });
  it("rejects names repeated across files", () => {
    expect(() => loadArtwork({ apple }, { apple })).toThrow(/apple/);
  });
  it.each([
    { bad: [] },
    { bad: [["mystery", { fill: "#ffffff" }]] },
    { bad: [["path", { fill: "#ffffff" }]] },
    { bad: [["path", { d: "", fill: "#ffffff" }]] },
    { bad: [["ellipse", { cx: "1", cy: "1", rx: "8", fill: "#ffffff" }]] },
    { bad: [["circle", { cx: "1", cy: "1", r: "0", fill: "#ffffff" }]] },
    { bad: [["circle", { cx: "1", cy: "1", r: 5, fill: "#ffffff" }]] },
    { bad: { base: "apple", paint: { skin: { fill: "none" } } } },
    { bad: { base: "apple", paint: { typo: { fill: "#ffdd44" } } } },
    { bad: { base: "apple", mark: [["circle", {}]] } },
    { bad: { base: "missing" } },
    { bad: { base: "apple", marks: [] } },
    { bad: { base: "apple", paint: { skin: { fill: "currentColor" } } } },
    { bad: [["path", { d: "M0 0H10L5 5Z", fill: "#ffffff", opacity: "0" }]] },
  ])("rejects malformed or invisible alternate $bad", ({ bad }) => {
    expect(() => loadArtwork({ apple, "apple:green": bad })).toThrow(/apple:green/);
  });
});
