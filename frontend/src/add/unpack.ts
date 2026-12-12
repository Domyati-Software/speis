import { type LotKey, normalizeVariant, variantFrom } from "../data/apply";
import type { AddCommand } from "../data/commands";
import type { Command } from "../data/speis";
import {
  addDays,
  type DateKind,
  defaultLocation,
  type FoodChoice,
  type IsoDate,
  type Location,
  namedExactly,
  predictedShelfLife,
  type ScanResult,
  type ShoppingItem,
  type UnknownHint,
} from "../ui/model";

export type Draft = {
  food: FoodChoice;
  /** The scanned code, so a confirmed food can be linked to it. */
  barcode: string | null;
  /** The receipt line's key, so the lot can find its line when the match was wrong. */
  receiptText: string | null;
  /** The food Speis guessed. Linking any other food counts as the member's own pick. */
  offeredFoodId: string | null;
  /** The food the code is already linked to on the server, if any. */
  linkedFoodId: string | null;
  /** The variety the code is linked with, so a changed one is linked again. */
  linkedVariant: string | null;
  /** The variety as typed, such as "Schoko". Tidied when it is added. */
  variant: string;
  productName: string | null;
  location: Location;
  expiresOn: IsoDate | null;
  dateKind: DateKind;
  /** Someone set a real date; until then the date is the estimate. */
  expiryTouched: boolean;
  /** Packs. For a food counted by the piece, each holds `packSize` pieces. */
  units: number;
  /** Pieces in one pack, for a food counted by the piece; `null` for any other food. */
  packSize: number | null;
  /** What the scanned code's package holds, from its link or the product: the default pack. */
  scannedPackSize: number | null;
  shoppingItem: ShoppingItem | null;
  /** Exact per-unit price in cents from an eBon PDF, if available. */
  unitPriceCents?: number | null;
};

export type Sheet =
  | { kind: "empty" }
  | { kind: "resolving"; barcode: string }
  | ({ kind: "unknown"; barcode: string; productName: string | null } & UnknownHint)
  | { kind: "draft"; draft: Draft; editing?: SessionEntry };

/** One row of "Scanned this unpack": one food added to one place, perhaps a few times. */
export type SessionEntry = {
  id: string;
  /** Every command undo takes back, in the order they were sent. */
  commands: string[];
  food: FoodChoice;
  variant: string | null;
  location: Location;
  barcode: string | null;
  receiptText: string | null;
  /** A remembered code added it at once, so nobody saw which food it became. */
  remembered: boolean;
  expiresOn: IsoDate | null;
  dateKind: DateKind;
  estimated: boolean;
  /** Packs, like a draft's. */
  units: number;
  packSize: number | null;
  /** The food was on the shopping list when it was added. */
  fromList: boolean;
  /** Pre-filled from the shopping basket; not sent to the server until confirmed. */
  staged?: boolean;
  /** The shopping list rows this staged entry came from, if any. */
  shoppingItems?: ShoppingItem[];
  undone: boolean;
};

export type UnpackState = { sheet: Sheet; session: SessionEntry[] };

export type Expiry = { expiresOn: IsoDate | null; dateKind: DateKind; estimated: boolean };

/** A change to the item in a form, the same for a scan and a receipt line. */
export type DraftEdit =
  | { type: "set_location"; location: Location }
  | { type: "set_expiry"; expiresOn: IsoDate | null; dateKind: DateKind }
  | { type: "set_units"; units: number }
  | { type: "set_variant"; variant: string }
  | { type: "set_pack_size"; packSize: number };

export type UnpackEvent =
  | DraftEdit
  | { type: "read"; barcode: string }
  | { type: "resolved"; result: ScanResult }
  | { type: "pick"; food: FoodChoice; shoppingItem?: ShoppingItem }
  | { type: "edit_entry"; entryId: string }
  | { type: "commit" }
  | { type: "discard" }
  | { type: "quick_add"; food: FoodChoice; shoppingItem: ShoppingItem }
  | {
      type: "add_now";
      food: FoodChoice;
      units: number;
      location?: Location;
      /** The scanned code to link the food to. */
      barcode?: string;
      variant?: string | null;
      packSize?: number | null;
      expiry?: Expiry;
      shoppingItem?: ShoppingItem;
      /** Commands the add depends on, such as creating the food. They go first. */
      before?: Command[];
    }
  | { type: "set_date"; entryId: string; expiresOn: IsoDate; dateKind: DateKind }
  | { type: "set_entry_variant"; entryId: string; variant: string }
  /** "Nicht das?": the row's lot is another food, and its code is linked to that one. */
  | { type: "set_entry_food"; entryId: string; food: FoodChoice }
  /** Undo of a fix: the row is as it was, and the server takes the fix back on its own. */
  | { type: "restore_entry"; entry: SessionEntry }
  | { type: "undo"; entryId: string }
  | { type: "revert"; entryId: string; commandIds: readonly string[]; units: number }
  | { type: "added"; entries: SessionEntry[] }
  | { type: "stage_basket"; items: readonly { food: FoodChoice; shoppingItem: ShoppingItem }[] }
  | { type: "commit_staged"; clearItems?: readonly ShoppingItem[] };

export type UnpackContext = {
  locations: readonly Location[];
  today: IsoDate;
  newId: () => string;
  now: () => string;
  /** Foods on the shopping list, so the session can say how many came off it. */
  listedFoodIds?: ReadonlySet<string>;
};

/** What the screen does after a step: send these commands, and give feedback for a bump. */
export type UnpackStep = { state: UnpackState; send: Command[]; bumped: boolean };

export const initialUnpack: UnpackState = { sheet: { kind: "empty" }, session: [] };

function predicted(food: FoodChoice, location: Location, today: IsoDate): IsoDate | null {
  const days = predictedShelfLife(food, location);
  return days === null ? null : addDays(today, days);
}

/**
 * The variety a scan or receipt line fills in: its printed `description`, unless the food is
 * already named that, as a new product named after the line is.
 */
export function describedVariant(food: FoodChoice, description: string | null | undefined): string {
  return description && !namedExactly(food.names, description) ? variantFrom(description) : "";
}

/** A food whose variety tells its lots apart, such as spices, was added without one. */
export function variantMissing(food: FoodChoice, variant: string | null | undefined): boolean {
  return food.needsVariant && normalizeVariant(variant) === null;
}

/** A variety typed for one food does not carry to another, which starts from the description. */
export function keptVariant(
  draft: Draft | null,
  food: FoodChoice,
  description: string | null | undefined,
): string {
  return draft?.food.id === food.id ? draft.variant : describedVariant(food, description);
}

export function draftFor(
  food: FoodChoice,
  context: UnpackContext,
  extra: Partial<
    Pick<
      Draft,
      | "barcode"
      | "receiptText"
      | "offeredFoodId"
      | "linkedFoodId"
      | "linkedVariant"
      | "variant"
      | "productName"
      | "units"
      | "shoppingItem"
      | "location"
      | "scannedPackSize"
      | "unitPriceCents"
    >
  > = {},
): Draft {
  const location = extra.location ?? defaultLocation(food, context.locations);
  const scannedPackSize = extra.scannedPackSize ?? null;
  return {
    food,
    barcode: null,
    receiptText: null,
    offeredFoodId: null,
    linkedFoodId: null,
    linkedVariant: null,
    variant: "",
    productName: null,
    units: 1,
    shoppingItem: null,
    ...extra,
    scannedPackSize,
    packSize: food.packSize === null ? null : (scannedPackSize ?? food.packSize),
    location,
    expiresOn: predicted(food, location, context.today),
    dateKind: food.dateKind,
    expiryTouched: false,
  };
}

/** The last row, if the next scan of its code should count as one more of it. */
export function lastEntry(state: UnpackState): SessionEntry | undefined {
  const last = state.session.at(-1);
  return last && !last.undone ? last : undefined;
}

/** A read of the code that is open or was just added: no lookup needed. */
export function isRepeat(state: UnpackState, barcode: string): boolean {
  const { sheet } = state;
  if (sheetBarcode(sheet) === barcode) return true;
  return sheet.kind === "empty" && lastEntry(state)?.barcode === barcode;
}

function stamp(context: UnpackContext) {
  return { id: context.newId(), occurred_at: context.now() };
}

/** `lot.units` counts packs; the add counts pieces for a food counted by the piece. */
function addCommand(
  context: UnpackContext,
  lot: Pick<
    SessionEntry,
    | "food"
    | "variant"
    | "location"
    | "expiresOn"
    | "dateKind"
    | "units"
    | "estimated"
    | "packSize"
    | "barcode"
    | "receiptText"
  > & { unitPriceCents?: number | null },
): AddCommand {
  return {
    type: "add",
    ...stamp(context),
    food_id: lot.food.id,
    location_id: lot.location.id,
    expires_on: lot.expiresOn,
    date_kind: lot.dateKind,
    units: lot.units * (lot.packSize ?? 1),
    estimated: lot.estimated,
    variant: lot.variant,
    ...(lot.packSize === null ? {} : { pack_size: lot.packSize }),
    ...(lot.barcode === null ? {} : { barcode: lot.barcode }),
    ...(lot.receiptText === null ? {} : { receipt_text: lot.receiptText }),
    ...(lot.unitPriceCents == null ? {} : { unit_price_cents: lot.unitPriceCents }),
  };
}

export function editDraft(draft: Draft, edit: DraftEdit, context: UnpackContext): Draft {
  switch (edit.type) {
    case "set_location":
      return {
        ...draft,
        location: edit.location,
        expiresOn: draft.expiryTouched
          ? draft.expiresOn
          : predicted(draft.food, edit.location, context.today),
      };
    case "set_expiry":
      return { ...draft, expiresOn: edit.expiresOn, dateKind: edit.dateKind, expiryTouched: true };
    case "set_units":
      return { ...draft, units: Math.max(1, edit.units) };
    case "set_variant":
      return { ...draft, variant: edit.variant };
    case "set_pack_size":
      return draft.packSize === null
        ? draft
        : { ...draft, packSize: Math.min(MAX_PACK_SIZE, Math.max(1, edit.packSize)) };
  }
}

const MAX_PACK_SIZE = 99;

/** The scanned code should remember this food, or a variety or pack size other than the one it has. */
function relinks(draft: Draft, variant: string | null): boolean {
  if (draft.linkedFoodId !== draft.food.id || draft.linkedVariant !== variant) return true;
  return draft.packSize !== null && draft.packSize !== draft.scannedPackSize;
}

/** Links a scanned code to a food and variety, so its next scan adds them at once. */
function linkCommand(
  context: UnpackContext,
  barcode: string,
  lot: Pick<SessionEntry, "food" | "variant" | "packSize">,
  picked = true,
): Command {
  return {
    type: "link_barcode",
    ...stamp(context),
    barcode,
    food_id: lot.food.id,
    variant: lot.variant,
    ...(lot.packSize === null ? {} : { pack_size: lot.packSize }),
    picked,
  };
}

/** The lot an added row went into. */
function entryLot(entry: SessionEntry): LotKey {
  return {
    food_id: entry.food.id,
    location_id: entry.location.id,
    expires_on: entry.expiresOn,
    variant: entry.variant,
  };
}

/**
 * The add, plus what the server cannot infer: linking a scanned code to the chosen food, and
 * taking a typed shopping list entry off the list. Food entries leave the list with the add.
 */
export function commit(
  draft: Draft,
  context: UnpackContext,
  before: Command[] = [],
): { entry: SessionEntry; send: Command[] } {
  const estimated = !draft.expiryTouched && draft.expiresOn !== null;
  const variant = normalizeVariant(draft.variant);
  const command = addCommand(context, { ...draft, variant, estimated });
  const send: Command[] = [...before, command];
  if (draft.barcode && relinks(draft, variant)) {
    const picked = draft.food.id !== draft.offeredFoodId;
    send.push(linkCommand(context, draft.barcode, { ...draft, variant }, picked));
  }
  const commands = [command.id];
  const listed = draft.shoppingItem;
  if (
    listed &&
    (listed.foodId !== draft.food.id || (listed.variant !== null && listed.variant !== variant))
  ) {
    const target = listed.foodId
      ? { food_id: listed.foodId, ...(listed.variant ? { variant: listed.variant } : {}) }
      : { text: listed.text ?? listed.name };
    const remove: Command = { type: "shopping_remove", ...stamp(context), ...target };
    send.push(remove);
    commands.push(remove.id);
  }
  return {
    entry: {
      id: command.id,
      commands,
      food: draft.food,
      variant,
      location: draft.location,
      barcode: draft.barcode,
      receiptText: draft.receiptText,
      remembered: false,
      expiresOn: draft.expiresOn,
      dateKind: draft.dateKind,
      estimated,
      units: draft.units,
      packSize: draft.packSize,
      fromList: context.listedFoodIds?.has(draft.food.id) ?? false,
      undone: false,
    },
    send,
  };
}

/** The scanned code the sheet shows or waits for, if any. */
export function sheetBarcode(sheet: Sheet): string | null {
  if (sheet.kind === "draft") return sheet.draft.barcode;
  return sheet.kind === "empty" ? null : sheet.barcode;
}

function draftFromEntry(entry: SessionEntry): Draft {
  return {
    food: entry.food,
    barcode: entry.barcode,
    receiptText: entry.receiptText,
    offeredFoodId: null,
    linkedFoodId: entry.remembered ? entry.food.id : null,
    linkedVariant: entry.remembered ? entry.variant : null,
    variant: entry.variant ?? "",
    productName: null,
    location: entry.location,
    expiresOn: entry.expiresOn,
    dateKind: entry.dateKind,
    expiryTouched: !entry.estimated,
    units: entry.units,
    packSize: entry.packSize,
    scannedPackSize: entry.packSize,
    shoppingItem: null,
  };
}

function withDraft(state: UnpackState, change: (draft: Draft) => Draft): UnpackState {
  if (state.sheet.kind !== "draft") return state;
  return { ...state, sheet: { ...state.sheet, draft: change(state.sheet.draft) } };
}

function sameEntry(a: SessionEntry, b: SessionEntry): boolean {
  return (
    !a.undone &&
    (a.staged ?? false) === (b.staged ?? false) &&
    a.food.id === b.food.id &&
    a.location.id === b.location.id &&
    a.variant === b.variant &&
    a.expiresOn === b.expiresOn &&
    a.dateKind === b.dateKind &&
    a.estimated === b.estimated &&
    a.packSize === b.packSize &&
    a.barcode === b.barcode &&
    a.remembered === b.remembered
  );
}

/** Merges an identical non-undone entry into one row (moving it to latest), or appends it. */
function appendSession(session: readonly SessionEntry[], entry: SessionEntry): SessionEntry[] {
  const index = session.findIndex((existing) => sameEntry(existing, entry));
  if (index === -1) return [...session, entry];
  const existing = session[index];
  if (!existing) return [...session, entry];
  const shoppingItems = [...(existing.shoppingItems ?? []), ...(entry.shoppingItems ?? [])];
  const merged: SessionEntry = {
    ...existing,
    units: existing.units + entry.units,
    commands: [...existing.commands, ...entry.commands],
    fromList: existing.fromList || entry.fromList,
    ...(shoppingItems.length > 0 ? { shoppingItems } : {}),
  };
  return [...session.slice(0, index), ...session.slice(index + 1), merged];
}

function withEntry(
  state: UnpackState,
  id: string,
  change: (entry: SessionEntry) => SessionEntry,
): UnpackState {
  return { ...state, session: state.session.map((e) => (e.id === id ? change(e) : e)) };
}

export function unpack(state: UnpackState, event: UnpackEvent, context: UnpackContext): UnpackStep {
  const done = (next: UnpackState, send: Command[] = [], bumped = false): UnpackStep => ({
    state: next,
    send,
    bumped,
  });
  const commitOpen = (): { session: SessionEntry[]; send: Command[] } => {
    if (state.sheet.kind !== "draft") return { session: state.session, send: [] };
    const { entry, send } = commit(state.sheet.draft, context);
    return { session: appendSession(state.session, entry), send };
  };
  const { sheet } = state;
  const empty: Sheet = { kind: "empty" };

  switch (event.type) {
    case "read": {
      if (sheetBarcode(sheet) === event.barcode) {
        return sheet.kind === "draft"
          ? done(
              withDraft(state, (d) => ({ ...d, units: d.units + 1 })),
              [],
              true,
            )
          : done(state);
      }
      const last = lastEntry(state);
      if (sheet.kind === "empty" && last && last.barcode === event.barcode) {
        const more = addCommand(context, { ...last, units: 1 });
        return done(
          withEntry(state, last.id, (e) => ({
            ...e,
            units: e.units + 1,
            commands: [...e.commands, more.id],
          })),
          [more],
          true,
        );
      }
      const { session, send } = commitOpen();
      return done({ session, sheet: { kind: "resolving", barcode: event.barcode } }, send);
    }
    case "resolved": {
      if (sheet.kind !== "resolving" || sheet.barcode !== event.result.barcode) return done(state);
      const { result } = event;
      if (result.kind === "unknown") {
        return done({
          ...state,
          sheet: {
            kind: "unknown",
            barcode: result.barcode,
            productName: result.productName,
            suggestedCategory: result.suggestedCategory ?? null,
            suggestedName: result.suggestedName ?? null,
            suggestedVariant: result.suggestedVariant ?? null,
          },
        });
      }
      const draft = draftFor(result.food, context, {
        barcode: result.barcode,
        offeredFoodId: result.kind === "suggested" ? result.food.id : null,
        linkedFoodId: result.kind === "known" ? result.food.id : null,
        linkedVariant: result.variant,
        variant: result.variant ?? describedVariant(result.food, result.productName),
        productName: result.productName,
        scannedPackSize: result.packSize,
      });
      if (result.kind === "known") {
        const { entry, send } = commit(draft, context);
        const remembered = { ...entry, remembered: true };
        return done(
          { sheet: empty, session: appendSession(state.session, remembered) },
          send,
          true,
        );
      }
      return done({ ...state, sheet: { kind: "draft", draft } });
    }
    case "pick": {
      const carried =
        sheet.kind === "draft"
          ? {
              barcode: sheet.draft.barcode,
              offeredFoodId: sheet.draft.offeredFoodId,
              linkedFoodId: sheet.draft.linkedFoodId,
              linkedVariant: sheet.draft.linkedVariant,
              variant: keptVariant(sheet.draft, event.food, sheet.draft.productName),
              productName: sheet.draft.productName,
              scannedPackSize: sheet.draft.scannedPackSize,
              units: sheet.draft.units,
              shoppingItem: sheet.draft.shoppingItem,
            }
          : sheet.kind === "unknown"
            ? {
                barcode: sheet.barcode,
                productName: sheet.productName,
                variant: sheet.suggestedVariant ?? describedVariant(event.food, sheet.productName),
              }
            : sheet.kind === "resolving"
              ? { barcode: sheet.barcode }
              : {};
      const shoppingItem =
        event.shoppingItem ?? ("shoppingItem" in carried ? carried.shoppingItem : null);
      return done({
        ...state,
        sheet: {
          kind: "draft",
          draft: draftFor(event.food, context, { ...carried, shoppingItem }),
          ...(sheet.kind === "draft" && sheet.editing ? { editing: sheet.editing } : {}),
        },
      });
    }
    case "edit_entry": {
      const entry = state.session.find((e) => e.id === event.entryId);
      if (!entry || entry.undone) return done(state);
      return done({
        ...state,
        sheet: { kind: "draft", draft: draftFromEntry(entry), editing: entry },
      });
    }
    case "set_location":
    case "set_expiry":
    case "set_units":
    case "set_variant":
    case "set_pack_size":
      return done(withDraft(state, (d) => editDraft(d, event, context)));
    case "commit": {
      if (sheet.kind === "draft" && sheet.editing?.staged) {
        const { draft, editing } = sheet;
        const estimated = !draft.expiryTouched && draft.expiresOn !== null;
        const variant = normalizeVariant(draft.variant);
        const updated: SessionEntry = {
          ...editing,
          food: draft.food,
          variant,
          location: draft.location,
          expiresOn: draft.expiresOn,
          dateKind: draft.dateKind,
          estimated,
          units: draft.units,
          packSize: draft.packSize,
        };
        const rest = state.session.filter((e) => e.id !== editing.id);
        return done({ session: appendSession(rest, updated), sheet: empty });
      }
      const { session, send } = commitOpen();
      return done({ session, sheet: empty }, send);
    }
    case "discard":
      return done({ ...state, sheet: empty });
    case "quick_add": {
      const { entry, send } = commit(
        draftFor(event.food, context, {
          units: event.shoppingItem.units,
          variant: event.shoppingItem.variant ?? "",
          shoppingItem: event.shoppingItem,
        }),
        context,
      );
      return done({ ...state, session: appendSession(state.session, entry) }, send);
    }
    case "add_now": {
      const draft = draftFor(event.food, context, {
        units: event.units,
        barcode: event.barcode ?? null,
        variant: event.variant ?? "",
        ...(event.packSize !== undefined ? { scannedPackSize: event.packSize } : {}),
        ...(event.location ? { location: event.location } : {}),
        ...(event.shoppingItem ? { shoppingItem: event.shoppingItem } : {}),
      });
      const dated = event.expiry
        ? {
            ...draft,
            expiresOn: event.expiry.expiresOn,
            dateKind: event.expiry.dateKind,
            expiryTouched: !event.expiry.estimated,
          }
        : draft;
      const { entry, send } = commit(dated, context, event.before);
      const session = appendSession(state.session, entry);
      const closes = event.barcode !== undefined && sheetBarcode(sheet) === event.barcode;
      return done({ session, sheet: closes ? empty : sheet }, send);
    }
    case "set_date": {
      const entry = state.session.find((e) => e.id === event.entryId);
      if (!entry || entry.undone) return done(state);
      const command: Command = {
        type: "set_expiry",
        ...stamp(context),
        lot: entryLot(entry),
        expires_on: event.expiresOn,
        date_kind: event.dateKind,
      };
      return done(
        withEntry(state, entry.id, (e) => ({
          ...e,
          expiresOn: event.expiresOn,
          dateKind: event.dateKind,
          estimated: false,
          commands: [...e.commands, command.id],
        })),
        [command],
      );
    }
    case "set_entry_variant": {
      const entry = state.session.find((e) => e.id === event.entryId);
      const variant = normalizeVariant(event.variant);
      if (!entry || entry.undone || variant === entry.variant) return done(state);
      const command: Command = {
        type: "set_variant",
        ...stamp(context),
        lot: entryLot(entry),
        variant,
      };
      const link = entry.barcode
        ? [linkCommand(context, entry.barcode, { ...entry, variant })]
        : [];
      return done(
        withEntry(state, entry.id, (e) => ({
          ...e,
          variant,
          commands: [...e.commands, command.id],
        })),
        [command, ...link],
      );
    }
    case "set_entry_food": {
      const entry = state.session.find((e) => e.id === event.entryId);
      if (!entry || entry.undone || entry.food.id === event.food.id) return done(state);
      const command: Command = {
        type: "set_food",
        ...stamp(context),
        lot: entryLot(entry),
        food_id: event.food.id,
      };
      return done(
        withEntry(state, entry.id, (e) => ({
          ...e,
          food: event.food,
          remembered: false,
          commands: [...e.commands, command.id],
        })),
        [command],
      );
    }
    case "restore_entry":
      return done(withEntry(state, event.entry.id, () => event.entry));
    case "undo":
      return done(withEntry(state, event.entryId, (e) => ({ ...e, undone: true })));
    case "revert": {
      const removed = new Set(event.commandIds);
      return done(
        withEntry(state, event.entryId, (e) => {
          const remaining = e.units - event.units;
          if (remaining <= 0) return { ...e, undone: true };
          return {
            ...e,
            units: remaining,
            commands: e.commands.filter((id) => !removed.has(id)),
          };
        }),
      );
    }
    case "added":
      return done({ ...state, session: [...state.session, ...event.entries] });
    case "stage_basket": {
      let session = state.session;
      for (const { food, shoppingItem } of event.items) {
        const variant = normalizeVariant(shoppingItem.variant);
        const draft = draftFor(food, context, {
          units: shoppingItem.units,
          variant: variant ?? "",
          shoppingItem,
        });
        const entry: SessionEntry = {
          id: context.newId(),
          commands: [],
          food: draft.food,
          variant,
          location: draft.location,
          barcode: null,
          receiptText: null,
          remembered: false,
          expiresOn: draft.expiresOn,
          dateKind: draft.dateKind,
          estimated: draft.expiresOn !== null,
          units: draft.units,
          packSize: draft.packSize,
          fromList: true,
          staged: true,
          shoppingItems: [shoppingItem],
          undone: false,
        };
        session = appendSession(session, entry);
      }
      return done({ ...state, session });
    }
    case "commit_staged": {
      const send: Command[] = [];
      const session = state.session.map((entry) => {
        if (entry.undone || !entry.staged) return entry;
        const command = addCommand(context, entry);
        send.push(command);
        const commands = [...entry.commands, command.id];
        for (const listed of entry.shoppingItems ?? []) {
          if (
            listed.foodId !== entry.food.id ||
            (listed.variant !== null && listed.variant !== entry.variant)
          ) {
            const target = listed.foodId
              ? { food_id: listed.foodId, ...(listed.variant ? { variant: listed.variant } : {}) }
              : { text: listed.text ?? listed.name };
            const remove: Command = { type: "shopping_remove", ...stamp(context), ...target };
            send.push(remove);
            commands.push(remove.id);
          }
        }
        return { ...entry, staged: false, commands };
      });
      for (const item of event.clearItems ?? []) {
        const target = item.foodId
          ? { food_id: item.foodId, ...(item.variant ? { variant: item.variant } : {}) }
          : { text: item.text ?? item.name };
        send.push({ type: "shopping_remove", ...stamp(context), ...target });
      }
      return done({ ...state, session }, send);
    }
  }
}

export function addedCount(session: readonly SessionEntry[]): number {
  return session.reduce((sum, entry) => sum + (entry.undone ? 0 : entry.units), 0);
}
