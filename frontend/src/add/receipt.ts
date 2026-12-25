import { normalizeVariant } from "../data/apply";
import {
  type CreateCategoryCommand,
  type CreateFoodCommand,
  creationCommands,
  type FoodCreation,
} from "../data/commands";
import { piecesIn } from "../data/map";
import type { ApiReviewedLine, Command } from "../data/speis";
import type {
  DateKind,
  FoodChoice,
  IsoDate,
  Location,
  MatchedScan,
  Missing,
  PhotoBox,
  Receipt,
  ReceiptItem,
  ReceiptPhotos,
  ReviewEdits,
  UnknownHint,
} from "../ui/model";
import { namedExactly } from "../ui/model";
import { commit, stamp } from "./commit";
import { type RecentMatch, recentAllocator } from "./recentAdds";
import {
  type Draft,
  type DraftEdit,
  describedVariant,
  draftFor,
  editDraft,
  keptVariant,
  locationForPrinted,
  type SessionEntry,
  scannedDraft,
  type UnpackContext,
} from "./unpack";

/** Reuse the same food for different flavours, including foods queued on this receipt. */
export function hintedFood(
  foods: readonly FoodChoice[],
  name: string,
  category: FoodChoice["category"],
): FoodChoice | undefined {
  return foods.find((food) => food.category === category && namedExactly(food.names, name));
}

/** What a receipt text stands for: a food with its variety, or not food (`foodId` null). */
type Choice = { foodId: FoodChoice["id"] | null; variant: string | null };

const NOT_FOOD: Choice = { foodId: null, variant: null };

function sameChoice(a: Choice | undefined, b: Choice): boolean {
  return a?.foodId === b.foodId && a.variant === b.variant;
}

/** One line of the receipt in the review list. Only a row with a food can be checked. */
export type ReceiptRow = {
  edits?: ReviewEdits;
  /** The alias key, null for a line that is never linked: picking its food links nothing. */
  text: string | null;
  /** What the receipt printed. */
  name: string;
  /** A food line's draft has the same units. */
  units: number;
  unitPriceCents?: number | null;
  /** Kept for the review of a collected photo, which says what the member changed. */
  offered: ReceiptItem["offered"];
  boxes?: readonly PhotoBox[];
  /** An item that Speis missed and the member added. Nothing printed is known of it: `text` is
   * null, so it links nothing, and `name` is its food's. */
  manual?: true;
  line:
    | {
        kind: "food";
        draft: Draft;
        checked: boolean;
        suggested: boolean;
        recent?: RecentMatch;
      }
    | ({ kind: "needs_food"; unavailable?: boolean } & UnknownHint)
    | { kind: "not_food" };
};

export function canScanPackage(row: ReceiptRow): boolean {
  return row.text !== null && row.line.kind === "needs_food";
}

export function acceptsLine(line: ReceiptRow["line"]): boolean {
  return line.kind === "not_food" || (line.kind === "food" && line.checked);
}

/** The packs of every checked line, which is what the add button says. */
export function unitsToAdd(rows: readonly ReceiptRow[]): number {
  return rows.reduce(
    (sum, { line, units }) => sum + (line.kind === "food" && line.checked ? units : 0),
    0,
  );
}

/**
 * What is still missing once the member added items by hand. They have no price, so the first one
 * settles a missing amount.
 */
export function stillMissing({
  rows,
  missing,
}: Pick<ReceiptReview, "missing"> & { rows: readonly ReceiptRow[] }): Missing | null {
  const found = unitsToAdd(rows.filter((row) => row.manual));
  if (missing === null || found === 0) return missing;
  if (missing.type === "amount_missing" || found >= missing.count) return null;
  return { ...missing, count: missing.count - found };
}

/** What the receipt prints and what of it was read. A figure that is not known is null. */
export type ReceiptSums = {
  readCents: number | null;
  totalCents: number | null;
  /** What is still missing, null once the member added it. */
  missing: Missing | null;
  /** The packs added by hand. */
  byHand: number;
};

/**
 * What was read of a receipt that Speis read incompletely, null when nothing was missing. The
 * amount read is the printed total less what it is short, so discounts and deposits, which are no
 * rows, count too.
 */
export function receiptSums({
  rows,
  missing,
  totalCents = null,
}: Pick<ReceiptReview, "missing" | "totalCents"> & {
  rows: readonly ReceiptRow[];
}): ReceiptSums | null {
  if (missing === null) return null;
  const read =
    missing.type === "amount_missing" && totalCents !== null ? totalCents - missing.cents : -1;
  return {
    readCents: read < 0 ? null : read,
    totalCents,
    missing: stillMissing({ rows, missing }),
    byHand: unitsToAdd(rows.filter((row) => row.manual)),
  };
}

/** What the line cost, null when no price was read. */
export function linePrice({ unitPriceCents, units }: ReceiptRow): number | null {
  return unitPriceCents == null ? null : unitPriceCents * units;
}

export type ReceiptReview = {
  rows: ReceiptRow[];
  /** What the server already remembers for a text. */
  linked: ReadonlyMap<string, Choice>;
  /** What the receipt itself shows was not read. */
  missing: Missing | null;
  /** The total it prints, null when none was read. */
  totalCents?: number | null;
  /** The store that printed it, so its links say where a line came from. */
  store: string;
  /** Custom foods created during review; sent only when the receipt is actually added. */
  pendingCreates?: readonly FoodCreation[];
  /** The photo's capture when receipt collection kept it. */
  captureId: string | null;
  /** The waiting receipt it is saved as, which adding takes off the list. */
  waitingId: string | null;
  photos?: ReceiptPhotos;
};

/** The food for a line, or for an item added by hand, as the food search and New product give it. */
export type FoodPick = {
  food: FoodChoice;
  variant?: string | null;
  create?: CreateFoodCommand;
  createCategory?: CreateCategoryCommand;
  location?: Location;
  expiry?: { expiresOn: IsoDate; dateKind: DateKind } | null;
};

export type ReceiptEvent =
  | { type: "toggle"; index: number }
  | { type: "confirm_scan"; index: number; result: MatchedScan }
  | ({ type: "pick"; index: number } & FoodPick)
  | ({ type: "add_manual" } & FoodPick)
  | { type: "not_food"; index: number }
  | { type: "is_food"; index: number }
  | (DraftEdit & { index: number });

/**
 * The printed line to show under a line's food: none when the variety is the whole line. A
 * variety cut short to fit still shows the line, as the part cut off, such as "(GYROS-ART)",
 * can be what tells a wrong guess.
 */
export function printedHint(variant: string | null, printed: string): string | null {
  return variant === normalizeVariant(printed) ? null : printed;
}

/** A line without a key names a counter category, such as "BELEG WURST/SCHINKEN", not a product. */
function printedProduct(row: { text: string | null; name: string }): string | null {
  return row.text === null ? null : row.name;
}

export function receiptReview(
  { items, missing, totalCents, store, captureId, waitingId, recentAdds, photos }: Receipt,
  context: UnpackContext,
): ReceiptReview {
  const linked = new Map<string, Choice>();
  // Allocate just once at review creation. Refetches never reset the member's choices.
  const allocate = recentAllocator(recentAdds);
  const rows = items.map((item): ReceiptRow => {
    const { text, name, units, match, unitPriceCents, offered, boxes, manual } = item;
    const price = unitPriceCents == null ? {} : { unitPriceCents };
    const row = {
      text,
      name,
      units,
      offered,
      ...price,
      ...(boxes && { boxes }),
      ...(manual && { manual }),
    };
    if (match.kind === "unknown") {
      return {
        ...row,
        line: {
          kind: "needs_food",
          suggestedCategory: match.suggestedCategory ?? null,
          suggestedName: match.suggestedName ?? null,
          suggestedVariant: match.suggestedVariant ?? null,
        },
      };
    }
    if (match.kind === "not_food") {
      if (text !== null) linked.set(text, NOT_FOOD);
      return { ...row, line: { kind: "not_food" } };
    }
    if (match.kind === "known" && text !== null) {
      linked.set(text, { foodId: match.food.id, variant: match.variant });
    }
    const printed = printedProduct({ text, name });
    const draft = draftFor(match.food, context, {
      units,
      variant: match.variant ?? describedVariant(match.food, printed),
      scannedPackSize: piecesIn(printed),
      receiptText: text,
      location: locationForPrinted(match.food, name, context.locations),
      ...price,
    });
    return {
      ...row,
      line: { kind: "food", draft, checked: true, suggested: match.kind === "suggested" },
    };
  });
  // Reconcile recent additions against the destination food after restoring user choices.
  const reconciled = rows.map((base, i) => {
    const row = restoreRow(base, items[i], context);
    const { line, edits } = row;
    if (line.kind !== "food") return row;
    const { draft } = line;
    const { quantity, checked, recent } = allocate(
      draft.food.id,
      normalizeVariant(draft.variant),
      row.units,
    );
    if (!recent || edits?.units_changed) return row;
    return {
      ...row,
      units: quantity,
      line: {
        ...line,
        draft: { ...draft, units: quantity },
        checked: edits?.checked ?? checked,
        recent,
      },
    };
  });
  return {
    rows: reconciled,
    linked,
    missing,
    totalCents,
    store,
    pendingCreates: [],
    captureId,
    waitingId,
    photos,
  };
}

export function moveLines(review: ReceiptReview) {
  return review.rows.map(({ text, name, units, unitPriceCents, edits, offered, manual }) => ({
    text,
    name,
    // Automatic deductions belong to the source household only.
    units: edits?.units_changed ? units : offered.units,
    unit_price_cents: unitPriceCents ?? null,
    edits,
    ...(manual && { manual }),
  }));
}

/** How the member left each line that was read when they added the receipt, for its capture. */
export function reviewedLines({ rows }: ReceiptReview): ApiReviewedLine[] {
  return rows
    .filter((row) => !row.manual)
    .map(({ text, name, units, offered, line }) => {
      const food = line.kind === "food" ? line.draft.food : null;
      return {
        text,
        name,
        read_units: offered.units,
        units,
        offered: offered.kind,
        offered_food_id: offered.foodId,
        offered_variant: offered.variant,
        outcome:
          line.kind === "food"
            ? line.checked
              ? "added"
              : "unchecked"
            : line.kind === "not_food"
              ? "not_food"
              : "no_food",
        food_id: food?.id ?? null,
        food_name: food?.names.de ?? null,
        variant: line.kind === "food" ? normalizeVariant(line.draft.variant) : null,
      };
    });
}

function pickedLine(row: ReceiptRow, draft: Draft): Extract<ReceiptRow["line"], { kind: "food" }> {
  return {
    kind: "food",
    checked: true,
    suggested: false,
    draft: {
      ...draft,
      receiptText: row.text,
      units: row.units,
      unitPriceCents: row.unitPriceCents ?? null,
    },
  };
}

function applyEdits(
  line: Extract<ReceiptRow["line"], { kind: "food" }>,
  edits: ReviewEdits,
  context: UnpackContext,
) {
  let draft = line.draft;
  if (edits.variant != null)
    draft = editDraft(draft, { type: "set_variant", variant: edits.variant }, context);
  if (edits.pack_size != null)
    draft = editDraft(draft, { type: "set_pack_size", packSize: edits.pack_size }, context);
  if (edits.location_kind) {
    const sameKind = context.locations.filter((l) => l.kind === edits.location_kind);
    const location = sameKind.find((l) => l.name === edits.location_name) ?? sameKind[0];
    if (location) draft = editDraft(draft, { type: "set_location", location }, context);
  }
  if (edits.date_kind)
    draft = editDraft(
      draft,
      { type: "set_expiry", dateKind: edits.date_kind, expiresOn: edits.expires_on ?? null },
      context,
    );
  return {
    ...line,
    draft,
    checked: edits.checked ?? line.checked,
    suggested: line.suggested && edits.variant == null,
  };
}

function restoreRow(
  row: ReceiptRow,
  item: ReceiptItem | undefined,
  context: UnpackContext,
): ReceiptRow {
  const edits = item?.edits;
  if (!edits) return row;
  row = { ...row, edits };
  if (edits.choice === "not_food" || edits.choice === "needs_food")
    return { ...row, line: { kind: edits.choice } };
  let line = row.line;
  if (edits.choice === "food") {
    const food = item.editedFood;
    if (!food)
      return {
        ...row,
        line: { kind: "needs_food", unavailable: true, suggestedVariant: edits.variant },
      };
    line = pickedLine(
      row,
      draftFor(food, context, {
        location: locationForPrinted(food, row.name, context.locations),
        barcode: edits.barcode ?? null,
        scannedPackSize: piecesIn(printedProduct(row)),
      }),
    );
  }
  if (line.kind !== "food") {
    // Even when an automatic match disappears, retain its corrections for the replacement.
    return {
      ...row,
      line: { kind: "needs_food", unavailable: true, suggestedVariant: edits.variant },
    };
  }
  return { ...row, line: applyEdits(line, edits, context) };
}

/** Remember only deliberate changes, leaving household-specific suggestions and estimates live. */
export function receipt(
  review: ReceiptReview,
  event: ReceiptEvent,
  context: UnpackContext,
): ReceiptReview {
  const { rows } = review;
  if (event.type === "add_manual") {
    const row: ReceiptRow = {
      text: null,
      name: event.food.names.de,
      units: 1,
      offered: { kind: "unknown", foodId: null, variant: null, units: 1 },
      manual: true,
      line: { kind: "needs_food" },
    };
    const index = rows.length;
    return receipt({ ...review, rows: [...rows, row] }, { ...event, type: "pick", index }, context);
  }
  const target = rows[event.index];
  if (!target) return review;
  const pick = (
    row: ReceiptRow,
    draft: Draft,
    selection: Extract<ReceiptEvent, { type: "pick" | "confirm_scan" }>,
  ): ReceiptRow => {
    const old = row.line.kind === "needs_food" && row.line.unavailable ? row.edits : undefined;
    const edits: ReviewEdits = {
      ...old,
      units_changed: row.edits?.units_changed,
      choice: "food",
      food_id: draft.food.id,
      barcode: draft.barcode,
      variant:
        selection.type === "pick" && selection.variant === undefined
          ? (old?.variant ?? draft.variant)
          : draft.variant,
      ...(selection.type === "pick" &&
        selection.location && {
          location_kind: draft.location.kind,
          location_name: draft.location.name,
        }),
      ...(draft.expiryTouched && { date_kind: draft.dateKind, expires_on: draft.expiresOn }),
      ...(selection.type === "confirm_scan" && { pack_size: draft.packSize }),
    };
    const line = pickedLine(row, draft);
    const name = row.manual ? draft.food.names.de : row.name;
    return { ...row, name, edits, line: old ? applyEdits(line, edits, context) : line };
  };
  const sameText = (change: (row: ReceiptRow) => ReceiptRow) =>
    rows.map((row) =>
      row === target || (target.text !== null && row.text === target.text) ? change(row) : row,
    );
  const onTarget = (change: (row: ReceiptRow) => ReceiptRow) =>
    rows.map((row, i) => (i === event.index ? change(row) : row));
  const withRows = (next: ReceiptRow[]) => ({ ...review, rows: next });

  switch (event.type) {
    case "toggle":
      return withRows(
        onTarget((row) =>
          row.line.kind === "food"
            ? {
                ...row,
                edits: { ...row.edits, checked: !row.line.checked },
                line: { ...row.line, checked: !row.line.checked },
              }
            : row,
        ),
      );
    case "confirm_scan": {
      if (!canScanPackage(target)) return review;
      const scanned = scannedDraft(event.result, context);
      return withRows(
        sameText((row) =>
          pick(row, row === target ? scanned : { ...scanned, barcode: null }, event),
        ),
      );
    }
    case "pick": {
      const existing = review.pendingCreates ?? [];
      const { create, createCategory } = event;
      const pendingCreates =
        create && !existing.some((c) => c.create.id === create.id)
          ? [...existing, { create, createCategory }]
          : existing;
      return {
        ...review,
        pendingCreates,
        rows: sameText((row) => {
          const printed = printedProduct(row);
          let draft = draftFor(event.food, context, {
            variant:
              event.variant !== undefined
                ? (event.variant ?? "")
                : keptVariant(
                    row.line.kind === "food" ? row.line.draft : null,
                    event.food,
                    printed,
                  ),
            scannedPackSize: piecesIn(printed),
            location: event.location ?? locationForPrinted(event.food, row.name, context.locations),
          });
          if (event.expiry) {
            draft = editDraft(draft, { type: "set_expiry", ...event.expiry }, context);
          }
          return pick(row, draft, event);
        }),
      };
    }
    case "not_food":
      if (target.manual) return withRows(rows.filter((row) => row !== target));
      return withRows(
        sameText((row) => ({
          ...row,
          edits: { choice: "not_food", units_changed: row.edits?.units_changed },
          line: { kind: "not_food" },
        })),
      );
    case "is_food":
      return withRows(
        sameText((row) => ({
          ...row,
          edits: { choice: "needs_food", units_changed: row.edits?.units_changed },
          line: { kind: "needs_food" },
        })),
      );
    case "set_variant":
    case "set_location":
    case "set_expiry":
    case "set_units":
    case "set_pack_size": {
      const update = event.type === "set_variant" ? sameText : onTarget;
      return withRows(
        update((row) => {
          if (row.line.kind !== "food") return row;
          const draft = editDraft(row.line.draft, event, context);
          const line = {
            ...row.line,
            draft,
            suggested: event.type !== "set_variant" && row.line.suggested,
            recent: event.type === "set_variant" ? undefined : row.line.recent,
          };
          const edits = { ...row.edits };
          switch (event.type) {
            case "set_variant":
              edits.variant = draft.variant;
              break;
            case "set_location":
              edits.location_kind = draft.location.kind;
              edits.location_name = draft.location.name;
              break;
            case "set_expiry":
              edits.expires_on = draft.expiresOn;
              edits.date_kind = draft.dateKind;
              break;
            case "set_pack_size":
              edits.pack_size = draft.packSize;
              break;
            case "set_units":
              return { ...row, line, units: draft.units, edits: { ...edits, units_changed: true } };
          }
          return { ...row, line, edits };
        }),
      );
    }
  }
}

type Link = Choice & { name: string; picked: boolean };

/**
 * What adding this review links: the choice of every printed text that differs from what the
 * server remembers. A text's choice is the food of its first checked row, or not food; an
 * unchecked row is no choice. `picked` is false for a guess the member left as it was, which is
 * Speis's choice, not theirs.
 */
export function linksToSave({
  rows,
  linked,
}: {
  rows: readonly ReceiptRow[];
  linked: ReceiptReview["linked"];
}): Map<string, Link> {
  const links = new Map<string, Link>();
  const chosen = new Set<string>();
  for (const { text, name, line } of rows) {
    if (text === null || chosen.has(text) || !acceptsLine(line)) continue;
    chosen.add(text);
    const choice =
      line.kind === "food"
        ? { foodId: line.draft.food.id, variant: normalizeVariant(line.draft.variant) }
        : NOT_FOOD;
    if (sameChoice(linked.get(text), choice)) continue;
    links.set(text, { ...choice, name, picked: !(line.kind === "food" && line.suggested) });
  }
  return links;
}

/**
 * Whether the row says it is remembered: the member chose its food, its variety or not food,
 * and adding the receipt saves that. A variety Speis filled in by itself is saved too, but the
 * member taught nothing there.
 */
export function teaches(
  { text, line, edits }: ReceiptRow,
  links: ReadonlyMap<string, { picked: boolean }>,
): boolean {
  if (text === null || !acceptsLine(line)) return false;
  const chose = edits?.choice !== undefined || edits?.variant != null;
  return chose && links.get(text)?.picked === true;
}

/**
 * Adds for every checked row, and one link for every text whose choice differs from what
 * the server remembers. A text's choice is the food of a checked row or not food; an unchecked
 * suggestion is no choice, so it links nothing. A waiting receipt goes first with a
 * `take_receipt` that every other command names, so the server applies them only if this take
 * got the receipt: never twice, from a retry, another tab or another member.
 */
export function commitReceipt(
  review: ReceiptReview,
  context: UnpackContext,
): { entries: SessionEntry[]; send: Command[] } {
  const { rows, store, pendingCreates = [], waitingId } = review;
  const take: Command | null =
    waitingId === null ? null : { type: "take_receipt", ...stamp(context), receipt_id: waitingId };
  const entries: SessionEntry[] = [];
  const adds: Command[] = [];
  const usedFoodIds = new Set<string>();
  for (const { line } of rows) {
    if (line.kind !== "food" || !line.checked) continue;
    usedFoodIds.add(line.draft.food.id);
    const added = commit(take ? { ...line.draft, take: take.id } : line.draft, context);
    entries.push(added.entry);
    adds.push(...added.send);
  }
  const links = [...linksToSave(review)].map(
    ([text, { foodId, variant, picked, name }]): Command => ({
      type: "link_receipt_text",
      ...stamp(context, take?.id),
      text,
      food_id: foodId,
      variant,
      picked,
      store,
      name,
    }),
  );
  const creates = creationCommands(
    ...pendingCreates.filter((c) => usedFoodIds.has(c.create.id)),
  ).map((command) => (take ? { ...command, receipt: take.id } : command));
  return { entries, send: [...(take ? [take] : []), ...creates, ...adds, ...links] };
}
