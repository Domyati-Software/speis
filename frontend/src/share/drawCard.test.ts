import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { COLOR, TILE } from "./drawCard";

/** The value a custom property has in the light theme, which each stylesheet declares first. */
function first(css: string, property: string): string | undefined {
  return css.match(new RegExp(`--${property}: (#\\w+);`))?.[1];
}

it("draws in the light theme's colours", () => {
  // A canvas cannot read a stylesheet, so the card keeps its own copy. This holds the two together.
  const system = readFileSync("src/ui/system.css", "utf8");
  expect(COLOR).toEqual({
    card: first(system, "card"),
    panel: first(system, "panel"),
    ink: first(system, "ink"),
    ink2: first(system, "ink-2"),
    brand: first(system, "brand"),
    brandInk: first(system, "brand-ink"),
    brandSoft: first(system, "brand-soft"),
    forest: first(system, "forest-card"),
    onForest: first(system, "on-forest"),
  });

  const app = readFileSync("src/index.css", "utf8");
  const tiles = [...app.matchAll(/^\[data-tile="(\w+)"\] \{([^}]*)\}/gm)].map(
    ([, hue, body = ""]) => [hue, { ground: first(body, "tb"), letters: first(body, "tf") }],
  );
  expect(TILE).toEqual(Object.fromEntries(tiles));
});
