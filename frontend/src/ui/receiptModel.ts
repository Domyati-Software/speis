import type { components } from "../api/schema";
import type { FoodChoice, FoodMatch, UnknownHint } from "./model";

export type ReviewEdits = components["schemas"]["ReviewEdits"];

/** `text` is the key a line is linked by, `name` what the receipt printed. */
export type ReceiptItem = {
  edits?: ReviewEdits;
  editedFood?: FoodChoice;
  /** The alias key, null for a line that is never linked, such as a category of counter goods. */
  text: string | null;
  name: string;
  units: number;
  /** The server match before catalog lookup and pending household links. */
  offered: {
    kind: "known" | "suggested" | "unknown" | "not_food";
    foodId: string | null;
    variant: string | null;
    units: number;
  };
  match: FoodMatch | ({ kind: "unknown" } & UnknownHint) | { kind: "not_food" };
  unitPriceCents?: number | null;
  /** The amount before any edit, null for a partially priced row. */
  linePriceCents?: number | null;
  /** Where the line is on the receipt's photos. */
  boxes?: readonly PhotoBox[];
  /** A member added it by hand before the receipt moved to this household. */
  manual?: boolean;
};

/** A printed word on a page: its corners as [x, y], clockwise from where its text starts, as
 * fractions of the image's width and height. On tilted paper it is tilted too. */
export type PhotoBox = { page: number; corners: readonly (readonly number[])[] };

/** The photo of a receipt that was read incompletely: the images uploaded just now, or the pages
 * that wait with the receipt on the server. An id stands for one image and never for a newer one. */
export type ReceiptPhotos =
  | { kind: "local"; files: readonly Blob[] }
  | { kind: "saved"; receiptId: string; ids: readonly string[] };

/** What the receipt itself shows was not read: items it counts, or an amount its total has
 * over the lines read. */
export type Missing =
  | { type: "items_missing"; count: number }
  | { type: "amount_missing"; cents: number };

/** A price note alone invites inspection without asking for confirmation. */
export type Incomplete = {
  missing: Missing | null;
  priceNote?: components["schemas"]["Receipt"]["price_note"];
  /** The total it prints, null when none was read. */
  totalCents: number | null;
  /** Null when no line that was read has a place on the photo. */
  photos: ReceiptPhotos | null;
};

/** `store` is the parser that read it: rewe, aldi, ... `captureId` is the photo's capture when
 * receipt collection kept it, which takes the review once the receipt is added. */
export type Receipt = {
  recentAdds?: components["schemas"]["RecentAdd"][];
  items: ReceiptItem[];
  totalCents?: number | null;
  incomplete: Incomplete | null;
  store: string;
  captureId: string | null;
  /** The waiting receipt it is saved as, until someone adds it or throws it away. */
  waitingId: string | null;
};

/** A receipt that waits until someone adds it or throws it away. */
export type WaitingReceipt = { id: string; store: string; receivedAt: string; lines: number };
