import { normalizeVariant } from "../data/apply";
import {
  type CreateCategoryCommand,
  type CreateFoodCommand,
  creationCommands,
  type FoodCreation,
} from "../data/commands";
import { piecesIn } from "../data/map";
import type { ApiParkReceipt, ApiReviewedLine, Command } from "../data/speis";
import type {
  DateKind,
  FoodChoice,
  IsoDate,
  Location,
  MatchedScan,
  Missing,
  Receipt,
  ReceiptItem,
  UnknownHint,
} from "../ui/model";
import { namedExactly } from "../ui/model";
import { commit } from "./commit";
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
  /** The alias key, null for a line that is never linked: picking its food links nothing. */
  text: string | null;
  /** What the receipt printed. */
  name: string;
  /** A food line's draft has the same units. */
  units: number;
  unitPriceCents?: number | null;
  /** Kept for the review of a collected photo, which says what the member changed. */
  offered: ReceiptItem["offered"];
  line:
    | {
        kind: "food";
        draft: Draft;
        checked: boolean;
        suggested: boolean;
        recent?: { units: number; full: boolean; at: string; by: string };
      }
    | ({ kind: "needs_food" } & UnknownHint)
    | { kind: "not_food" };
};

export function canScanPackage(row: ReceiptRow): boolean {
  return row.text !== null && row.line.kind === "needs_food";
}

export function acceptsLine(line: ReceiptRow["line"]): boolean {
  return line.kind === "not_food" || (line.kind === "food" && line.checked);
}

export type ReceiptReview = {
  rows: ReceiptRow[];
  /** What the server already remembers for a text. */
  linked: ReadonlyMap<string, Choice>;
  /** What the receipt itself shows was not read. */
  missing: Missing | null;
  /** The store that printed it, so its links say where a line came from. */
  store: string;
  /** Custom foods created during review; sent only when the receipt is actually added. */
  pendingCreates?: readonly FoodCreation[];
  /** The photo's capture when receipt collection kept it. */
  captureId: string | null;
};

export type ReceiptEvent =
  | { type: "toggle"; index: number }
  | { type: "confirm_scan"; index: number; result: MatchedScan }
  | {
      type: "pick";
      index: number;
      food: FoodChoice;
      variant?: string | null;
      create?: CreateFoodCommand;
      createCategory?: CreateCategoryCommand;
      location?: Location;
      expiry?: { expiresOn: IsoDate; dateKind: DateKind } | null;
    }
  | { type: "not_food"; index: number }
  | { type: "is_food"; index: number }
  | (DraftEdit & { index: number });

/** A line without a key names a counter category, such as "BELEG WURST/SCHINKEN", not a product. */
function printedProduct(row: { text: string | null; name: string }): string | null {
  return row.text === null ? null : row.name;
}

export function receiptReview(
  { items, missing, store, captureId, recentAdds }: Receipt,
  context: UnpackContext,
): ReceiptReview {
  const linked = new Map<string, Choice>();
  // Allocate just once at review creation. Refetches never reset the member's choices.
  const available = recentAdds?.map((add) => ({ ...add }));
  const rows = items.map(({ text, name, units, match, unitPriceCents, offered }): ReceiptRow => {
    const price = unitPriceCents == null ? {} : { unitPriceCents };
    const row = { text, name, units, offered, ...price };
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
    let remaining = units;
    let first: NonNullable<Receipt["recentAdds"]>[number] | undefined;
    for (const add of available ?? []) {
      if (!remaining) break;
      if (
        !add.units ||
        add.food_id !== draft.food.id ||
        add.variant !== normalizeVariant(draft.variant)
      )
        continue;
      first ??= add;
      const used = Math.min(remaining, add.units);
      remaining -= used;
      add.units -= used;
    }
    const recent = first && {
      units: units - remaining,
      full: remaining === 0,
      at: first.added_at,
      by: first.added_by,
    };
    return {
      ...row,
      units: remaining || units,
      line: {
        kind: "food",
        draft: { ...draft, units: remaining || units },
        checked: remaining > 0,
        suggested: match.kind === "suggested",
        recent,
      },
    };
  });
  return { rows, linked, missing, store, pendingCreates: [], captureId };
}

/** The receipt's lines in the shape `POST /receipts/waiting` accepts for later review. */
export function parkableReceipt(review: ReceiptReview): ApiParkReceipt {
  return {
    store: review.store,
    lines: review.rows.map(({ text, name, units, unitPriceCents, line }) => ({
      text,
      name,
      units:
        line.kind === "food" && line.recent
          ? units + (line.recent.full ? 0 : line.recent.units)
          : units,
      unit_price_cents: unitPriceCents ?? null,
    })),
    missing: review.missing,
    capture_id: review.captureId,
  };
}

/** How the member left each line when they added the receipt, for its capture. */
export function reviewedLines({ rows }: ReceiptReview): ApiReviewedLine[] {
  return rows.map(({ text, name, units, offered, line }) => {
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

function pickedLine(row: ReceiptRow, draft: Draft): ReceiptRow["line"] {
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

export function receipt(
  review: ReceiptReview,
  event: ReceiptEvent,
  context: UnpackContext,
): ReceiptReview {
  const { rows } = review;
  const target = rows[event.index];
  if (!target) return review;
  const sameText = (change: (row: ReceiptRow) => ReceiptRow["line"]) =>
    rows.map((row) =>
      row === target || (target.text !== null && row.text === target.text)
        ? { ...row, line: change(row) }
        : row,
    );
  const onTarget = (change: (row: ReceiptRow) => ReceiptRow) =>
    rows.map((row, i) => (i === event.index ? change(row) : row));
  const withRows = (next: ReceiptRow[]) => ({ ...review, rows: next });

  switch (event.type) {
    case "toggle":
      return withRows(
        onTarget((row) =>
          row.line.kind === "food"
            ? { ...row, line: { ...row.line, checked: !row.line.checked } }
            : row,
        ),
      );
    case "confirm_scan": {
      if (!canScanPackage(target)) return review;
      const scanned = scannedDraft(event.result, context);
      return withRows(
        sameText((row) =>
          pickedLine(row, row === target ? scanned : { ...scanned, barcode: null }),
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
          return pickedLine(row, draft);
        }),
      };
    }
    case "not_food":
      return withRows(sameText(() => ({ kind: "not_food" })));
    case "is_food":
      return withRows(sameText(() => ({ kind: "needs_food" })));
    case "set_variant":
      return withRows(
        sameText((row) =>
          row.line.kind === "food"
            ? {
                ...row.line,
                recent: undefined,
                suggested: false,
                draft: editDraft(row.line.draft, event, context),
              }
            : row.line,
        ),
      );
    case "set_location":
    case "set_expiry":
    case "set_units":
    case "set_pack_size":
      return withRows(
        onTarget((row) => {
          if (row.line.kind !== "food") return row;
          const draft = editDraft(row.line.draft, event, context);
          return { ...row, units: draft.units, line: { ...row.line, draft } };
        }),
      );
  }
}

/**
 * Adds for every checked row, and one link for every text whose choice differs from what
 * the server remembers. A text's choice is the food of a checked row or not food; an unchecked
 * suggestion is no choice, so it links nothing.
 */
export function commitReceipt(
  { rows, linked, store, pendingCreates = [] }: ReceiptReview,
  context: UnpackContext,
): { entries: SessionEntry[]; send: Command[] } {
  const entries: SessionEntry[] = [];
  const adds: Command[] = [];
  const usedFoodIds = new Set<string>();
  const chosen = new Map<string, Choice & { name: string; picked: boolean }>();
  for (const { text, name, line } of rows) {
    if (!acceptsLine(line)) continue;
    if (line.kind === "food") {
      usedFoodIds.add(line.draft.food.id);
      const added = commit(line.draft, context);
      entries.push(added.entry);
      adds.push(...added.send);
    }
    if (text !== null && !chosen.has(text)) {
      // A guess the member left as it was is Speis's, not theirs.
      const picked = !(line.kind === "food" && line.suggested);
      chosen.set(text, {
        ...(line.kind === "food"
          ? { foodId: line.draft.food.id, variant: normalizeVariant(line.draft.variant) }
          : NOT_FOOD),
        name,
        picked,
      });
    }
  }
  const links = [...chosen]
    .filter(([text, choice]) => !sameChoice(linked.get(text), choice))
    .map(
      ([text, choice]): Command => ({
        type: "link_receipt_text",
        id: context.newId(),
        occurred_at: context.now(),
        text,
        food_id: choice.foodId,
        variant: choice.variant,
        picked: choice.picked,
        store,
        name: choice.name,
      }),
    );
  const creates = pendingCreates.filter((c) => usedFoodIds.has(c.create.id));
  return { entries, send: [...creationCommands(...creates), ...adds, ...links] };
}
