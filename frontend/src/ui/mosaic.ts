/** A place in the mosaic, in cells from the top left. */
export type MosaicSlot = { x: number; y: number; w: number; h: number };

/** Where each item goes. A renderer only multiplies the cells by its own cell size. */
export type MosaicLayout<Item> = {
  columns: number;
  rows: number;
  tiles: readonly { slot: MosaicSlot; item: Item }[];
  /** The place that says how many more items there are, when they do not all fit. */
  more: { slot: MosaicSlot; count: number } | null;
};

const COLUMNS = 6;
const BAND_ROWS = 2;

const slot = (x: number, y: number, w = 1, h = w): MosaicSlot => ({ x, y, w, h });

const BIG = slot(0, 0, 2);
const SECOND_BIG = slot(2, 0, 2);

/** How one to nine tiles fill a band of six by two cells without a gap, the largest first. */
const BANDS: readonly (readonly MosaicSlot[])[] = [
  [slot(0, 0, 6, 2)],
  [slot(0, 0, 3, 2), slot(3, 0, 3, 2)],
  [BIG, SECOND_BIG, slot(4, 0, 2)],
  [BIG, SECOND_BIG, slot(4, 0, 2, 1), slot(4, 1, 2, 1)],
  [BIG, SECOND_BIG, slot(4, 0, 2, 1), slot(4, 1), slot(5, 1)],
  [BIG, SECOND_BIG, slot(4, 0), slot(5, 0), slot(4, 1), slot(5, 1)],
  [BIG, slot(2, 0, 2, 1), slot(4, 1, 2, 1), slot(4, 0), slot(5, 0), slot(2, 1), slot(3, 1)],
  [BIG, slot(2, 0, 2, 1), ...[4, 5].map((x) => slot(x, 0)), ...[2, 3, 4, 5].map((x) => slot(x, 1))],
  [BIG, ...[2, 3, 4, 5].flatMap((x) => [slot(x, 0), slot(x, 1)])],
];

/** More tiles than this fill two bands. */
const ONE_BAND = 5;
export const MOSAIC_TILES = 2 * BANDS.length;

/** The slots of a mosaic of `count` tiles, the largest first. The second band is mirrored. */
function mosaicSlots(count: number): MosaicSlot[] {
  const counts = count <= ONE_BAND ? [count] : [Math.ceil(count / 2), Math.floor(count / 2)];
  return counts
    .flatMap((size, band) =>
      (BANDS[size - 1] ?? []).map((place) => ({
        ...place,
        x: band === 0 ? place.x : COLUMNS - place.x - place.w,
        y: place.y + band * BAND_ROWS,
      })),
    )
    .sort((a, b) => b.w * b.h - a.w * a.h);
}

/**
 * Lays the items out as one gapless rectangle, the first on the largest tile. It knows nothing
 * about the DOM, so a picture to share can draw the same mosaic.
 */
export function mosaicLayout<Item>(items: readonly Item[]): MosaicLayout<Item> {
  const slots = mosaicSlots(Math.min(items.length, MOSAIC_TILES));
  const rows = Math.max(0, ...slots.map((place) => place.y + place.h));
  const last = items.length > MOSAIC_TILES ? slots.pop() : undefined;
  return {
    columns: COLUMNS,
    rows,
    tiles: items.flatMap((item, index) => {
      const place = slots[index];
      return place ? [{ slot: place, item }] : [];
    }),
    more: last ? { slot: last, count: items.length - slots.length } : null,
  };
}
