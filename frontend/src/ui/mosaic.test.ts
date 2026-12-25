import { describe, expect, it } from "vitest";
import { MOSAIC_TILES, type MosaicLayout, mosaicLayout } from "./mosaic";

describe("the mosaic", () => {
  const items = (count: number) => Array.from({ length: count }, (_, index) => index);

  /** Every cell each slot covers, as "x,y". */
  const cells = ({ tiles, more }: MosaicLayout<number>) =>
    [...tiles.map((tile) => tile.slot), ...(more ? [more.slot] : [])].flatMap(({ x, y, w, h }) =>
      Array.from({ length: w * h }, (_, i) => `${x + (i % w)},${y + Math.floor(i / w)}`),
    );

  it.each(items(MOSAIC_TILES + 2).map((index) => index + 1))(
    "fills its rectangle without a gap or an overlap with %i foods",
    (count) => {
      const layout = mosaicLayout(items(count));
      const covered = cells(layout);

      expect(new Set(covered).size).toBe(covered.length);
      expect(covered).toHaveLength(layout.columns * layout.rows);
      expect(layout.tiles.map((tile) => tile.item)).toEqual(items(layout.tiles.length));
    },
  );

  it("gives the food rescued most often the largest tile", () => {
    const areas = mosaicLayout(items(12)).tiles.map(({ slot }) => slot.w * slot.h);

    expect(areas).toEqual([...areas].sort((a, b) => b - a));
    expect(areas[0]).toBeGreaterThan(areas.at(-1) ?? 0);
  });

  it("says how many foods are left over once it is full", () => {
    expect(mosaicLayout(items(MOSAIC_TILES)).more).toBeNull();

    const layout = mosaicLayout(items(MOSAIC_TILES + 5));
    expect(layout.tiles.length + (layout.more?.count ?? 0)).toBe(MOSAIC_TILES + 5);
    expect(layout.more?.count).toBe(6);
  });

  it("is empty without foods", () => {
    expect(mosaicLayout([])).toMatchObject({ rows: 0, tiles: [], more: null });
  });
});
