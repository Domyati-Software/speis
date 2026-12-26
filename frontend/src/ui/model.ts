import type { TFunction } from "i18next";
import type { components } from "../api/schema";
import type { FoodIconName } from "./foodIcons.gen";
import { variantLabel } from "./variety";

export type Language = "de" | "en";
export type HomeIcon = components["schemas"]["HouseholdSummary"]["icon"];
const HOME_ICON_SET: Record<HomeIcon, true> = {
  cottage: true,
  apartment: true,
  cabin: true,
  beach: true,
  camper: true,
  garden: true,
  office: true,
  farmhouse: true,
  cats: true,
  dogs: true,
  pets: true,
};
export const HOME_ICONS = Object.keys(HOME_ICON_SET) as readonly HomeIcon[];
export const DEFAULT_HOME_ICON: HomeIcon = "cottage";

/** A calendar date as `YYYY-MM-DD`. Never converted to a `Date` in local time. */
export type IsoDate = string;

export type Names = Record<Language, string>;
export type Level = "full" | "half" | "low";
export type DateKind = "use_by" | "best_before";
export type LocationKind = "fridge" | "freezer" | "pantry" | "other";
export type TileHue = components["schemas"]["CategoryOut"]["tile"];
export type MemberHue = "blue" | "peach" | "green" | "lilac";
export type Category = components["schemas"]["FoodOut"]["category"];
export type LotKey = components["schemas"]["LotKey"];

export type MemberRef = { name: string; initial: string; hue: MemberHue };

export type Member = MemberRef & {
  id: string;
  role: "owner" | "member";
  isYou: boolean;
};

export type Location = {
  id: string;
  name: string;
  kind: LocationKind;
  defaultNames?: Names;
};

export type HouseholdRef = {
  id: string;
  name: string;
  icon: HomeIcon;
  role: "owner" | "member";
  isMain: boolean;
  canPersonalize: boolean;
  members: number;
  owners: number;
  notifyTrips: boolean;
  notifyExpiry: boolean;
  expiryWarningDays: number[];
  notifyCheck: boolean;
  checkEveryDays: number;
  combineCheckWithExpiry: boolean;
  notifyFreezer: boolean;
  freezerAfterMonths: number;
  freezerEveryDays: number;
  notifyReceipts: boolean;
  receiptPushSilent: boolean;
  /** When the fridge check reminder they asked for goes out, null when none is set. */
  checkRemindAt: string | null;
  /** Whether to show the after-your-shop card once a receipt is added. */
  showAfterShop: boolean;
  /** Default quick-preset delay (in minutes) for one-shot fridge check reminders. */
  checkReminderDelayMinutes: number;
};

export type Me = {
  id: string;
  name: string;
  language: Language;
  /** The Google sign-in address, the only one Speis takes receipt mail from. */
  email: string;
  mainHouseholdId: string;
  households: HouseholdRef[];
  onboarded: boolean;
  /** Sorted HH:MM times in each household’s timezone. */
  digestTimes: string[];
  /** The browsers that receive this account's pushes. */
  pushDevices: number;
  /** The offers they closed, on any device. */
  closedPrompts: Prompt[];
  /** The last day without reminders, the check or trip pushes, null while not paused. */
  remindersPausedUntil: IsoDate | null;
};

export type Prompt = "reminder_card" | "first_check";

export type MonthStats = { eaten: number; frozen: number; discarded: number };
export type MonthImpact = { savedCents: number; currency: string };
export type LastMonthImpact = MonthImpact & {
  /** The first day of the month the household's server counted. Missing in a cached household or
   * from a server older than this field. */
  month?: IsoDate;
};

export type Household = {
  id: string;
  name: string;
  role: "owner" | "member";
  members: Member[];
  needsInvite: boolean;
  locations: Location[];
  thisMonth: MonthStats;
  lastMonth: MonthStats;
  rescuedThisWeek: number;
  /** Weeks in a row in which someone kept the kitchen up to date. One quiet week is forgiven. */
  weekStreak: number;
  /** The week that is running already counts. */
  weekKept: boolean;
  /** Lifetime items added by this household, or null when stats could not be loaded. */
  totalAdded: number | null;
  impactThisMonth?: MonthImpact;
  impactLastMonth?: LastMonthImpact;
  /** A member's mail has reached the receipt address, so receipts by email are set up. */
  getsReceiptMail: boolean;
  autoAddEbons: boolean;
};

/** A generic food the user can add: from the frequent grid, search, a scan, or the shopping list. */
export type FoodChoice = {
  id: string;
  key?: string | null;
  names: Names;
  /** Other names and common spellings, such as "Mozarella", that search finds it by. */
  aliases: readonly string[];
  /** The two letters on its tile. The catalog sets them where two foods would look alike. */
  short: Names;
  /** The picture on its tile in place of the letters: a catalog food has one, a custom food none. */
  icon: FoodIconName | null;
  /** The food's catalog or category default icon before any household override. */
  defaultIcon?: FoodIconName | null;
  category: Category;
  tile: TileHue;
  locationKind: LocationKind;
  defaultLocationId: string | null;
  /** What sets its shelf life, by location id. */
  predictions: Predictions;
  /** The category's rough estimate by kind of location, for a food the server has not seen yet. */
  kindDays: Partial<Record<LocationKind, number | null>>;
  openedDays: number | null;
  dateKind: DateKind;
  addCount: number;
  /**
   * The units always wanted at home: pieces for a food counted by the piece, else containers.
   * Below it, the food goes on the list.
   */
  minQuantity: number;
  /** The household made this food, so it may rename it. */
  custom: boolean;
  catalogMatchId?: string | null;
  /** A dish the household cooked: a custom food among the leftovers. */
  homemade: boolean;
  /** Varieties the catalog suggests, such as the types of flour. Never chosen on their own. */
  variants: string[];
  /** The variety is what tells two of this food apart, as with spices, so adding asks for it. */
  needsVariant: boolean;
  /**
   * Set for a food counted by the piece, such as eggs: the pieces in the pack the household
   * adds. Its lots count pieces, and have no fill level.
   */
  packSize: number | null;
  /** Remembered or catalog pack size, even while tracking whole packs. */
  defaultPackSize?: number | null;
  /** Remembered pack sizes by variant name, e.g. Still -> 6, Sprudel -> 12. */
  variantPackSizes?: Readonly<Record<string, number>>;
  /** Median days between distinct adds once the household has added this food on 4+ days. */
  cadenceDays?: number | null;
};

/**
 * What sets how long a food keeps in one place, from each source: days the household fixed, the
 * median of its typed dates and how many, and the catalog's days.
 */
export type ShelfLifeLayers = components["schemas"]["ShelfLifeLayers"];

/** Shelf life layers by location id. A place where nothing sets a shelf life is left out. */
export type Predictions = Readonly<Record<string, ShelfLifeLayers>>;

/**
 * An expected shelf life and where it comes from. `learnedFrom` counts the typed dates Speis
 * keeps, also under a fixed value.
 */
export type Prediction = {
  days: number;
  source: "fixed" | "learned" | "built_in";
  learnedFrom: number;
};

/** The household's fixed days, else its learned days, else the catalog's: `resolve` in predict.py. */
export function resolve(layers: ShelfLifeLayers | undefined): Prediction | null {
  if (!layers) return null;
  const learnedFrom = layers.learned?.count ?? 0;
  if (layers.fixed !== null) return { days: layers.fixed, source: "fixed", learnedFrom };
  if (layers.learned) return { days: layers.learned.days, source: "learned", learnedFrom };
  if (layers.built_in === null) return null;
  return { days: layers.built_in, source: "built_in", learnedFrom: 0 };
}

// Milk drinks share their catalog categories with foods such as yogurt and cooking cream.
const MILK_DRINKS = new Set([
  "milk",
  "uht_milk",
  "buttermilk",
  "kefir",
  "milk_drink",
  "protein_drink",
  "plant_drink",
  "oat_milk",
  "soy_milk",
  "almond_milk",
  "coconut_drink",
  "rice_milk",
]);

export function usesBottleUnits(item: { category: Category }): boolean {
  return item.category === "drinks" || item.category === "alcohol";
}

export function isDrink(item: Pick<StockItem, "category" | "foodKey">): boolean {
  return usesBottleUnits(item) || (item.foodKey != null && MILK_DRINKS.has(item.foodKey));
}

export function variantPackSize(
  food: Pick<FoodChoice, "packSize" | "variantPackSizes">,
  variant: string | null | undefined,
  fallback?: number | null,
): number | null {
  if (variant && food.variantPackSizes?.[variant]) return food.variantPackSizes[variant];
  return fallback !== undefined ? fallback : food.packSize;
}

/** One lot: all units of one food in one location with one expiry date. */
export type StockItem = {
  id: string;
  key: LotKey;
  foodId: string;
  foodKey?: string | null;
  names: Names;
  short: Names;
  icon: FoodIconName | null;
  /** The food's catalog or category default icon before any household override. */
  defaultIcon?: FoodIconName | null;
  variants?: readonly string[];
  /** The flavor or variety, such as "Schoko": part of the lot's key. */
  variant: string | null;
  /** The food goes by its variety, as spices do: "Zimt". */
  needsVariant: boolean;
  category: Category;
  tile: TileHue;
  location: Location;
  level: Level;
  units: number;
  expiresOn: IsoDate | null;
  dateKind: DateKind;
  openedOn: IsoDate | null;
  /** The day it went into a freezer, and null anywhere else or where nobody knows. */
  frozenOn: IsoDate | null;
  needsReview: boolean;
  /** Nobody typed the date: it is a prediction, shown with "~". */
  estimated: boolean;
  homemade: boolean;
  /** Its units are pieces or portions that go one at a time, not packs with a fill level. */
  counted: boolean;
  /** Pieces per pack when counted by the piece, or null when tracked as whole packs. */
  packSize?: number | null;
  missingBottles?: number;
  /** From the food: what sets its shelf life by location id, and after opening. */
  predictions: Predictions;
  openedDays: number | null;
  addedOn: IsoDate;
  /** For the avatar on the row. Null where nobody is recorded, and for someone living alone. */
  addedBy: MemberRef | null;
  confirmedOn: IsoDate;
  confirmedAt: string;
  /** The code or receipt line it was added from, so a wrong match can be fixed from the lot. */
  source: LinkKey | null;
};

/** A barcode, or a receipt line by its key: what Speis remembers a food for. */
export type LinkKey = { source: "barcode" | "receipt_line"; key: string };

/** A barcode or receipt line the household linked, for "What Speis remembers". */
export type RememberedLink = LinkKey & {
  /**
   * What the list calls it: the printed line, or the variety a code was linked with. Null for an
   * Aldi line known only by its article number, which nobody can read.
   */
  name: string | null;
  /** The store a line was last linked from: rewe, aldi, ... */
  store: string | null;
  /** Null: the line is not food. */
  food: FoodChoice | null;
  variant: string | null;
  packSize: number | null;
  /** Named in the row. Null when that person has left the household. */
  linkedBy: MemberRef | null;
  linkedAt: string;
  /** A member chose the food; false while it is what Speis guessed and someone kept. */
  picked: boolean;
};

/** How long one food keeps in one place, and why. */
export type ShelfLife = { food: FoodChoice; location: Location; prediction: Prediction };

/** How long the food keeps in each of these places where Speis can say. */
export function shelfLivesOf(food: FoodChoice, locations: readonly Location[]): ShelfLife[] {
  return locations.flatMap((location) => {
    const prediction = predictionAt(food, location);
    return prediction ? [{ food, location, prediction }] : [];
  });
}

/**
 * Every food and place whose shelf life the household set, by fixing it or by its typed dates, in
 * the order given.
 */
export function householdShelfLives(
  foods: readonly FoodChoice[],
  locations: readonly Location[],
): ShelfLife[] {
  return foods
    .flatMap((food) => shelfLivesOf(food, locations))
    .filter((shelfLife) => shelfLife.prediction.source !== "built_in");
}

/** One row of "What Speis remembers": a linked code or receipt line, or a shelf life. */
export type Remembered = { key: string; food: FoodChoice | null } & (
  | { kind: RememberedLink["source"]; link: RememberedLink }
  | { kind: "shelf_life"; shelfLife: ShelfLife }
);

/** How much the household has taught Speis, by the four kinds the Intelligence screen names. */
export type LearnedCounts = {
  barcodes: number;
  receipts: number;
  places: number;
  shelfLives: number;
};

const REMEMBERED_KEY: Record<Remembered["kind"], Exclude<keyof LearnedCounts, "places">> = {
  barcode: "barcodes",
  receipt_line: "receipts",
  shelf_life: "shelfLives",
};

/**
 * Counts what Speis remembers. Every food has a place Speis would guess, so only the foods the
 * household has put away itself count as places it knows.
 */
export function learnedCounts(
  remembered: readonly Pick<Remembered, "kind">[],
  foods: readonly Pick<FoodChoice, "addCount">[],
): LearnedCounts {
  const counts: LearnedCounts = { barcodes: 0, receipts: 0, places: 0, shelfLives: 0 };
  for (const { kind } of remembered) counts[REMEMBERED_KEY[kind]] += 1;
  for (const { addCount } of foods) if (addCount > 0) counts.places += 1;
  return counts;
}

export type ShoppingItem = {
  id: string;
  name: string;
  foodId: string | null;
  /** The flavor or variety to buy, such as "Erdbeere" or "Zimt". */
  variant: string | null;
  text: string | null;
  units: number;
  source: "auto" | "manual";
  /** For the avatar on the row. Null where nobody is recorded, and for someone living alone. */
  addedBy: MemberRef | null;
  checked: boolean;
  /** Who said they will get it on a shopping trip. Never set for an entry in the basket. */
  claimedBy: Member | null;
};

/** A member at the store. */
export type ShoppingTrip = { member: Member; startedAt: string };

/** A food a code or receipt line stands for, with the variety it was linked with. */
export type FoodMatch = {
  kind: "known" | "suggested";
  food: FoodChoice;
  /**
   * The variety a known code or line remembers, or a receipt line's own written out: empty when it
   * says no more than the food. Null leaves it to the printed description.
   */
  variant: string | null;
};

/** Hints the backend provides for an unrecognized barcode or receipt line. */
export type UnknownHint = {
  suggestedCategory?: Category | null;
  suggestedName?: string | null;
  suggestedVariant?: string | null;
};

/** `packSize` is what the code's package holds, when the link or the product says so. */
export type MatchedScan = FoodMatch & {
  barcode: string;
  productName: string | null;
  packSize: number | null;
  /** Remembered or catalog pack size, even while tracking whole packs. */
  defaultPackSize?: number | null;
  /** Remembered pack sizes by variant name, e.g. Still -> 6, Sprudel -> 12. */
  variantPackSizes?: Readonly<Record<string, number>>;
  /** Median days between distinct adds once the household has added this food on 4+ days. */
  cadenceDays?: number | null;
};

export type ScanResult =
  | MatchedScan
  | ({ kind: "unknown"; barcode: string; productName: string | null } & UnknownHint);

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

/** What Speis knows of a receipt that it read incompletely. */
export type Incomplete = {
  missing: Missing;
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
  incomplete: Incomplete | null;
  store: string;
  captureId: string | null;
  /** The waiting receipt it is saved as, until someone adds it or throws it away. */
  waitingId: string | null;
};

/** A receipt that waits until someone adds it or throws it away. */
export type WaitingReceipt = { id: string; store: string; receivedAt: string; lines: number };

export type FoodGroup = { key: string; foodId: string; lots: StockItem[] };

/** One row per food and variety, soonest first: "Proteinpudding · Schoko" and "· Vanille" are two. */
export function byFood(items: readonly StockItem[]): FoodGroup[] {
  const groups = new Map<string, FoodGroup>();
  for (const item of [...items].sort(byExpiry)) {
    const key = `${item.foodId}|${item.variant ?? ""}`;
    const group = groups.get(key) ?? { key, foodId: item.foodId, lots: [] };
    groups.set(key, { ...group, lots: [...group.lots, item] });
  }
  return [...groups.values()];
}

/** What naming a lot needs to know about its food. */
export type Named = { names: Names; needsVariant: boolean; variants?: readonly string[] };

/**
 * A food whose variety is the thing, such as spices, goes by its variety alone once it has one:
 * "Zimt", not "Gewürze · Zimt". Its food's name then stands where a category would.
 */
export function namedByVariant(
  food: Pick<Named, "needsVariant">,
  variant: string | null | undefined,
): variant is string {
  return food.needsVariant && !!variant;
}

export function displayVariant(
  food: Pick<Named, "variants"> | null | undefined,
  value: string,
  language: Language,
) {
  return food?.variants?.includes(value) ? variantLabel(value, language) : value;
}

export function lotName(
  name: string,
  food: Pick<Named, "needsVariant" | "variants">,
  variant?: string | null,
  language?: Language,
) {
  if (namedByVariant(food, variant)) return variant;
  return variant
    ? `${name} · ${language ? displayVariant(food, variant, language) : variant}`
    : name;
}

export type HistoryKind =
  | "added"
  | "opened"
  | "level_set"
  | "used_up"
  | "discarded"
  | "gone"
  | "frozen"
  | "expiry_set"
  | "confirmed"
  | "moved";

export type HistoryEntry = {
  id: string;
  kind: HistoryKind;
  on: IsoDate;
  /** For the avatar on the row. Null where nobody is recorded, and for someone living alone. */
  by: MemberRef | null;
  location: string;
  level: Level | null;
};

export type Invite = { code: string; url: string; expiresOn: IsoDate };

const DAY_MS = 86_400_000;

function dayNumber(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) / DAY_MS;
}

export function toIsoDate(date: Date): IsoDate {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayIso(): IsoDate {
  return toIsoDate(new Date());
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

/** Calendar months later, on the same day or the month's last day if it has fewer. */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y = 2026, m = 1, d = 1] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The month the recap on Home is about, in the first three days of a new one. Null as long as
 * the total is of an older month: the household can be in another timezone than the phone, and a
 * cached total can be from before the month turned. */
export function recapMonth(impact: LastMonthImpact | undefined, today: IsoDate): IsoDate | null {
  const lastMonth = addMonths(`${today.slice(0, 8)}01` as IsoDate, -1);
  if (!impact || impact.savedCents <= 0 || Number(today.slice(8)) > 3) return null;
  return (impact.month ?? lastMonth) === lastMonth ? lastMonth : null;
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round(dayNumber(to) - dayNumber(from));
}

function utc(date: IsoDate): Date {
  return new Date(dayNumber(date) * DAY_MS);
}

export function formatDate(date: IsoDate, language: Language, style: "long" | "short"): string {
  const options: Intl.DateTimeFormatOptions =
    style === "long"
      ? { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }
      : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat(language, options).format(utc(date));
}

export function formatDayMonth(date: IsoDate, language: Language): string {
  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(utc(date));
}

/** "today", "yesterday", "3 days ago", "in 2 days", or "28 Nov" beyond a week. */
export function relativeDay(
  date: IsoDate,
  today: IsoDate,
  t: TFunction,
  language: Language,
): string {
  const days = daysBetween(today, date);
  if (days === 0) return t("relative.today");
  if (days === -1) return t("relative.yesterday");
  if (days === 1) return t("relative.tomorrow");
  if (days < 0 && days > -7) return t("relative.daysAgo", { count: -days });
  if (days > 0 && days < 7) return t("relative.inDays", { count: days });
  return formatDayMonth(date, language);
}

/** The day the oldest of these lots went into the freezer, or null when none remembers one. */
export function frozenSince(lots: readonly Pick<StockItem, "frozenOn">[]): IsoDate | null {
  let earliest: IsoDate | null = null;
  for (const { frozenOn } of lots) {
    if (frozenOn && (earliest === null || frozenOn < earliest)) earliest = frozenOn;
  }
  return earliest;
}

/**
 * Food groups in the order a shelf lists them: by name, and in a freezer the longest frozen
 * first. A freezer date is a rough guess, so what counts there is how long food has been in.
 */
export function shelfOrder<T extends { group: FoodGroup; label: string }>(
  rows: readonly T[],
  language: Language,
): T[] {
  const byName = (a: T, b: T) => a.label.localeCompare(b.label, language);
  const inFreezer = rows.every(({ group }) =>
    group.lots.every((lot) => lot.location.kind === "freezer"),
  );
  if (!inFreezer) return [...rows].sort(byName);
  // Lots without a day sort last: nobody knows how long they have been in.
  const since = (row: T) => frozenSince(row.group.lots) ?? "9999-12-31";
  return [...rows].sort((a, b) => since(a).localeCompare(since(b)) || byName(a, b));
}

/** "3 weeks ago", "2 months ago": how long ago, rounded the way people say it. */
export function agoLabel(date: IsoDate, today: IsoDate, t: TFunction, language: Language): string {
  const days = daysBetween(date, today);
  if (days < 14) return relativeDay(date, today, t, language);
  if (days < 60) return t("relative.weeksAgo", { count: Math.round(days / 7) });
  return t("relative.monthsAgo", { count: Math.round(days / 30) });
}

export function shortLabel(name: string): string {
  const letters = [...name.replace(/[^\p{L}]/gu, "")];
  return (letters[0] ?? "?").toUpperCase() + (letters[1] ?? "").toLowerCase();
}

/** Tile letters for a name the catalog does not know: a custom food, or text being typed. */
export function shortNames(name: string): Names {
  const label = shortLabel(name);
  return { de: label, en: label };
}

export type Tone = "red" | "amber" | "green" | "none";

export type ExpiryBadge = {
  tone: Tone;
  /** Filled for a use-by date, outlined for a best-before date. */
  filled: boolean;
  /** A passed best-before date reads "Check it" with an eye icon. */
  check: boolean;
  label: string;
  caption: string;
};

export function expiryTone(days: number | null): Tone {
  if (days === null) return "none";
  if (days <= 0) return "red";
  if (days <= 3) return "amber";
  return "green";
}

export function durationLabel(days: number, t: TFunction): string {
  if (days < 60 && days >= 7 && days % 7 === 0) return t("badge.weeks", { count: days / 7 });
  if (days < 14) return t("badge.days", { count: days });
  if (days < 60) return t("badge.weeks", { count: Math.round(days / 7) });
  return t("badge.months", { count: Math.round(days / 30) });
}

/**
 * Why a date is an estimate: the prediction behind it, or `unexplained` for an estimate whose
 * reason Speis no longer knows, such as a lot's.
 */
export type Estimate = Pick<Prediction, "learnedFrom"> & {
  source: Prediction["source"] | "unexplained";
};

export const UNEXPLAINED: Estimate = { source: "unexplained", learnedFrom: 0 };

/** An estimate is approximate, "~", unless the household fixed its days. */
export function isApproximate(estimate: Estimate | null): boolean {
  return estimate !== null && estimate.source !== "fixed";
}

/** "10 Tage" for days the household fixed, "~ 1 Woche" for an estimate, "1 Woche" for a typed date. */
export function shelfLifeLabel(days: number, estimate: Estimate | null, t: TFunction): string {
  if (estimate?.source === "fixed") return t("badge.days", { count: days });
  return `${isApproximate(estimate) ? "~ " : ""}${durationLabel(days, t)}`;
}

/** Why a shelf life is what it is: the household fixed it, its own dates, or the category's usual one. */
export function estimateReason(prediction: Prediction, category: string, t: TFunction): string {
  return t(`expiry.reason.${prediction.source}`, { count: prediction.learnedFrom, category });
}

export type DatedItem = Pick<StockItem, "expiresOn" | "dateKind"> & { estimated?: boolean };

export function expiryBadge(
  item: DatedItem,
  today: IsoDate,
  t: TFunction,
  language: Language,
): ExpiryBadge {
  const kind = t(`dateKind.${item.dateKind}`);
  const filled = item.dateKind === "use_by";
  if (item.expiresOn === null) {
    return { tone: "none", filled: false, check: false, label: t("badge.noDate"), caption: "" };
  }
  const days = daysBetween(today, item.expiresOn);
  const guess = item.estimated ? "~" : "";
  const relative = relativeDay(item.expiresOn, today, t, language);
  const when = item.estimated ? `~ ${relative}` : `${kind} ${relative}`;
  const caption = item.estimated && !filled ? t("flows.estimated") : kind;
  if (days < 0 && !filled) {
    return { tone: "amber", filled: false, check: true, label: t("badge.check"), caption: when };
  }
  if (days < 0) {
    return { tone: "red", filled, check: false, label: t("badge.overdue"), caption: when };
  }
  if (days === 0)
    return { tone: "red", filled, check: false, label: guess + t("badge.today"), caption };
  if (days === 1) {
    return { tone: "amber", filled, check: false, label: guess + t("badge.tomorrow"), caption };
  }
  return {
    tone: expiryTone(days),
    filled,
    check: false,
    label: guess + durationLabel(days, t),
    caption,
  };
}

/**
 * How many of `items` are due today or past their date, in the look of the most pressing one. It
 * asks to check them when all are past a best-before date. The caption names the use-by date when
 * one of them has it, because that one is about safety. Null when none is due.
 */
export function dueBadge(
  items: readonly DatedItem[],
  today: IsoDate,
  t: TFunction,
  language: Language,
): ExpiryBadge | null {
  const due = items.filter(({ expiresOn }) => expiresOn !== null && expiresOn <= today);
  const badges = due.map((item) => expiryBadge(item, today, t, language));
  const red = badges.filter((badge) => badge.tone === "red");
  const worst = red.find((badge) => badge.filled) ?? red[0] ?? badges[0];
  if (!worst) return null;
  const label = t(worst.check ? "badge.toCheck" : "badge.due", { count: due.length });
  return { ...worst, label, caption: worst.filled ? t("badge.useByInline") : "" };
}

export type UrgencyGroup = "today" | "next3" | "week" | "later";

export function urgencyGroup(expiresOn: IsoDate | null, today: IsoDate): UrgencyGroup {
  if (expiresOn === null) return "later";
  const days = daysBetween(today, expiresOn);
  if (days <= 0) return "today";
  if (days <= 3) return "next3";
  if (days <= 7) return "week";
  return "later";
}

export function byExpiry(a: StockItem, b: StockItem): number {
  if (a.expiresOn !== b.expiresOn) {
    if (a.expiresOn === null) return 1;
    if (b.expiresOn === null) return -1;
    return a.expiresOn < b.expiresOn ? -1 : 1;
  }
  if (a.dateKind !== b.dateKind) return a.dateKind === "use_by" ? -1 : 1;
  return a.names.de.localeCompare(b.names.de);
}

export function groupByUrgency(
  items: readonly StockItem[],
  today: IsoDate,
): Record<UrgencyGroup, StockItem[]> {
  const groups: Record<UrgencyGroup, StockItem[]> = { today: [], next3: [], week: [], later: [] };
  for (const item of [...items].sort(byExpiry)) {
    groups[urgencyGroup(item.expiresOn, today)].push(item);
  }
  return groups;
}

/** Every day of the weeks that cover `month`, Monday first, for a calendar grid. */
export function monthGrid(month: IsoDate): IsoDate[] {
  const first = `${month.slice(0, 7)}-01`;
  const weekday = (utc(first).getUTCDay() + 6) % 7;
  const start = addDays(first, -weekday);
  const next = addDays(first, 32).slice(0, 7);
  const days: IsoDate[] = [];
  for (let day = start; day.slice(0, 7) !== next || days.length % 7 !== 0; day = addDays(day, 1)) {
    days.push(day);
  }
  return days;
}

/** A category's rough shelf life in this kind of place, if it has one. */
export function kindDays(
  days: FoodChoice["kindDays"] | undefined,
  kind: LocationKind,
): number | null {
  return days?.[kind] ?? null;
}

/** The food's shelf life in this place, built in from its category for a food the server has not seen. */
export function predictionAt(food: FoodChoice, location: Location): Prediction | null {
  const layers = food.predictions[location.id];
  return resolve({
    fixed: layers?.fixed ?? null,
    learned: layers?.learned ?? null,
    built_in: layers?.built_in ?? food.kindDays[location.kind] ?? null,
  });
}

export function predictedShelfLife(food: FoodChoice, location: Location): number | null {
  return predictionAt(food, location)?.days ?? null;
}

export function defaultLocation(food: FoodChoice, locations: readonly Location[]): Location {
  const location =
    locations.find((l) => l.id === food.defaultLocationId) ??
    locations.find((l) => l.kind === food.locationKind) ??
    locations[0];
  if (!location) throw new Error("a household always has at least one location");
  return location;
}

/** A name equal to the text, ignoring case and surrounding spaces. */
export function namedExactly(names: Names | readonly string[], text: string): boolean {
  const wanted = text.trim().toLocaleLowerCase();
  return Object.values(names).some((name) => name.trim().toLocaleLowerCase() === wanted);
}

function normalizedFoodName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/**
 * Another custom food in the same household with the same normalized name, when no built-in
 * catalog match exists.
 */
export function findDuplicateCustomFood<
  T extends Pick<FoodChoice, "id" | "custom" | "catalogMatchId" | "names">,
>(food: T | undefined, foods: readonly T[] | undefined): T | undefined {
  if (!food?.custom || food.catalogMatchId || !foods) return undefined;
  const wanted = normalizedFoodName(food.names.de);
  return foods.find(
    (other) =>
      other.custom && other.id !== food.id && normalizedFoodName(other.names.de) === wanted,
  );
}

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/gh/g, "g");
}

function compact(folded: string): string {
  return folded.replace(/[\s-]+/g, "");
}

/** Accent-folded text with spaces and hyphens collapsed, for German compound matching. */
export function compactText(text: string): string {
  return compact(fold(text.trim()));
}

/** Whether `text` matches `query` when spaces and hyphens are collapsed (e.g. "Chili Pulver" == "Chilipulver"). */
export function namedCompactly(names: Names | readonly string[], text: string): boolean {
  const wanted = compactText(text);
  if (wanted.length < 4) return false;
  return Object.values(names).some((name) => compactText(name) === wanted);
}

/** Whether `text` holds what is typed, ignoring case and accents. */
export function matchesQuery(text: string, query: string): boolean {
  return fold(text).includes(fold(query.trim()));
}

function matchStrength(name: string, q: string, qc: string): number | undefined {
  const n = fold(name);
  if (n.includes(q)) {
    if (n === q) return 0;
    const words = n.split(/[\s\-/]+/);
    if (words.includes(q)) return 1;
    if (n.startsWith(q)) return 2;
    if (words.some((word) => word.startsWith(q))) return 3;
    return 4;
  }
  if (qc !== q && qc.length >= 4) {
    const nc = compact(n);
    if (nc === qc) return 0;
    if (nc.startsWith(qc)) return 2;
    if (nc.includes(qc)) return 4;
  }
  return undefined;
}

/** Compare sources before match strength. Alias-only matches keep household order. */
function rankMatch(names: Names, q: string, qc: string, language: Language) {
  const shown = matchStrength(names[language] || names.de, q, qc);
  if (shown !== undefined) return { source: 0, strength: shown };
  const other = matchStrength(names[language === "de" ? "en" : "de"], q, qc);
  if (other !== undefined) return { source: 1, strength: other };
  return { source: 2, strength: 0 };
}

/**
 * Foods whose name or alias contains the query (including spaced/hyphenated German compounds such
 * as "Chili Pulver" for "Chilipulver"), ranked with whole names, words and active-language matches
 * first. When none contains the query, falls back to foods whose name or alias is inside the
 * query, longest first, so "Milch vom Bauern" or "Bio-Eier" still offers Milch or Eier.
 */
export function searchFoods<T extends { names: Names; aliases?: readonly string[] }>(
  foods: readonly T[],
  query: string,
  language: Language = "de",
): T[] {
  const q = fold(query.trim());
  const qc = compact(q);
  const tryCompact = qc !== q && qc.length >= 4;
  const terms = (food: T) => [...Object.values(food.names), ...(food.aliases ?? [])].map(fold);
  const direct = foods.filter((food) =>
    terms(food).some((term) => term.includes(q) || (tryCompact && compact(term).includes(qc))),
  );
  if (direct.length > 0) {
    if (q === "") return direct;
    return direct
      .map((food) => ({ food, ...rankMatch(food.names, q, qc, language) }))
      .sort((a, b) => a.source - b.source || a.strength - b.strength)
      .map(({ food }) => food);
  }
  const qWords = q.split(/[\s-]+/).filter(Boolean);
  const joinedSpans = new Set<string>();
  if (qWords.length > 1) {
    for (let i = 0; i < qWords.length; i++) {
      let joined = "";
      for (let j = i; j < qWords.length; j++) {
        joined += qWords[j];
        if (j > i && joined.length >= 4) joinedSpans.add(joined);
      }
    }
  }
  const longest = (food: T) =>
    Math.max(
      ...terms(food).map((term) => {
        if (term.length >= 3 && q.includes(term)) return term.length;
        if (joinedSpans.size > 0) {
          const tc = compact(term);
          if (tc.length >= 4 && joinedSpans.has(tc)) return tc.length;
        }
        return 0;
      }),
    );
  return foods
    .map((food) => ({ food, score: longest(food) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ food }) => food);
}

/**
 * What the shopping list suggests while someone types. The name shown in `language` decides
 * first: a full match, then a whole word ("H-Milch" for "milch"), then a name or word prefix,
 * then one that holds it. A food that matches only in the other language comes after those.
 * Within each group the order of `foods` stays, so the foods the household adds most come first.
 */
export function suggestFoods<T extends { names: Names }>(
  foods: readonly T[],
  query: string,
  language: Language,
  limit = 5,
): T[] {
  const q = fold(query.trim());
  if (q === "") return [];
  return searchFoods(foods, query, language).slice(0, limit);
}

/**
 * How many to buy and of what, from "2x Milch", "2 × Milch", "2 Milch", "Milch 2x" or "Milch x2".
 * Anything else is one of the whole text, so "7up", "1,5 % Milch" and "500 g Mehl" keep their
 * numbers.
 */
export function splitQuantity(text: string): { quantity: number; name: string } {
  const trimmed = text.trim();
  const before =
    /^(\d{1,3})\s*(?:[x×]\s+|×|\s+(?!(?:k?g|m?l|[cd]l|gramm|liter)(?:\s|$)))(\S.*)$/i.exec(trimmed);
  const after = /^(.*\S)\s+(?:(\d{1,3})\s*[x×]|[x×]\s*(\d{1,3}))$/i.exec(trimmed);
  const quantity = Number(before?.[1] ?? after?.[2] ?? after?.[3]);
  const name = (before?.[2] ?? after?.[1] ?? "").trim();
  return quantity >= 1 && name ? { quantity, name } : { quantity: 1, name: trimmed };
}

/** A use by item nobody answered for this long is logged as gone: unknown, not waste. */
export const GONE_AFTER_DAYS = 7;

export function isExpired(item: DatedItem, today: IsoDate): boolean {
  return item.expiresOn !== null && item.expiresOn < today;
}

/** Lots past their date, oldest first. */
export function expiredItems(items: readonly StockItem[], today: IsoDate): StockItem[] {
  return items
    .filter((item) => isExpired(item, today))
    .sort((a, b) => (a.expiresOn ?? "").localeCompare(b.expiresOn ?? ""));
}

/** Nobody answered for a use by lot this long after its date: it is logged as gone. */
export function abandoned(item: StockItem, today: IsoDate): boolean {
  return (
    item.dateKind === "use_by" &&
    item.expiresOn !== null &&
    daysBetween(item.expiresOn, today) >= GONE_AFTER_DAYS
  );
}

/** True when `foodId` is on the shopping list and not yet checked off into the basket. */
export function isOnShoppingList(
  items: readonly ShoppingItem[] | undefined,
  foodId: string,
): boolean {
  return (items ?? []).some((entry) => entry.foodId === foodId && !entry.checked);
}

/** Extracts the bare invite code from either a code or a pasted invite URL. */
export function parseInviteCode(raw: string): string {
  const trimmed = raw.trim();
  const match = /\/invite\/([^/?#]+)/i.exec(trimmed);
  return match?.[1] ? decodeURIComponent(match[1]).trim() : trimmed;
}
