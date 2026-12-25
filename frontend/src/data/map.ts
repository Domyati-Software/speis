import { FOOD_ICONS, type FoodIconName } from "../ui/foodIcons.gen";
import {
  addMonths,
  type Category,
  type Figures,
  type FoodChoice,
  type FoodMatch,
  type HistoryEntry,
  type HistoryKind,
  type Household,
  type Language,
  lotName,
  type Me,
  type Member,
  type MemberHue,
  type MemberRef,
  type MonthStats,
  type Predictions,
  type Receipt,
  type ReceiptItem,
  type RememberedLink,
  resolve,
  type ScanResult,
  type ShelfLifeLayers,
  type ShoppingItem,
  type ShoppingTrip,
  type StockItem,
  shortNames,
  type TileHue,
  todayIso,
  toIsoDate,
  type UnknownHint,
  type WaitingReceipt,
} from "../ui/model";
import { keyOf, type Lot, learnedDateKind, lotId, MAX_UNITS, variantFrom } from "./apply";
import { minimumChange } from "./commands";
import type { Snapshot } from "./optimistic";
import type {
  Alias,
  ApiCatalog,
  ApiEvent,
  ApiFood,
  ApiHousehold,
  ApiMe,
  ApiReceipt,
  ApiShoppingEntry,
  ApiStats,
  ApiTrip,
  ApiWaitingReceipt,
  Command,
  ReceiptLink,
  Resolution,
} from "./speis";

const MEMBER_HUES: readonly MemberHue[] = ["blue", "peach", "green", "lilac"];

/** The local calendar date of a timestamp. */
export function localDate(timestamp: string): string {
  return toIsoDate(new Date(timestamp));
}

export function toMe(me: ApiMe): Me {
  return {
    id: me.id,
    name: me.display_name,
    language: me.locale,
    email: me.email,
    mainHouseholdId: me.main_household_id,
    households: me.households.map((h) => ({
      id: h.id,
      name: h.name,
      icon: h.icon,
      role: h.role,
      isMain: h.id === me.main_household_id,
      canPersonalize: h.can_personalize,
      members: h.member_count,
      owners: h.owner_count,
      notifyTrips: h.notify_trips,
      notifyExpiry: h.notify_expiry,
      expiryWarningDays: h.expiry_warning_days,
      notifyCheck: h.notify_check,
      checkEveryDays: h.check_every_days,
      combineCheckWithExpiry: h.combine_check_with_expiry,
      notifyFreezer: h.notify_freezer,
      freezerAfterMonths: h.freezer_after_months,
      freezerEveryDays: h.freezer_every_days,
      notifyReceipts: h.notify_receipts ?? true,
      receiptPushSilent: h.receipt_push_silent ?? true,
      checkRemindAt: h.check_remind_at ?? null,
      showAfterShop: h.show_after_shop,
      checkReminderDelayMinutes: h.check_reminder_delay_minutes,
    })),
    onboarded: me.onboarded,
    digestTimes: me.digest_times,
    pushDevices: me.push_devices,
    closedPrompts: me.closed_prompts,
    remindersPausedUntil: me.reminders_paused_until ?? null,
  };
}

function toMonthStats({ eaten, frozen, thrown_away }: ApiStats["this_month"]): MonthStats {
  return { eaten, frozen, discarded: thrown_away };
}

export function toFigures(stats: ApiStats): Figures {
  const currency = stats.currency ?? "EUR";
  return {
    countedOn: todayIso(),
    month: addMonths(stats.last_month_start, 1),
    thisMonth: toMonthStats(stats.this_month),
    lastMonth: toMonthStats(stats.last_month),
    impactThisMonth: { savedCents: stats.rescued_cents_this_month ?? 0, currency },
    impactLastMonth: {
      savedCents: stats.rescued_cents_last_month ?? 0,
      currency,
      month: stats.last_month_start,
    },
    rescuedThisWeek: stats.rescued_this_week,
    weekStreak: stats.week_streak ?? 0,
    weekKept: stats.week_kept ?? false,
    totalAdded: stats.total_added,
  };
}

/** The version before this one saved the figures as a part of the household, and it still reads that
 * record after a rollback. Without these fields its Home would fail. */
const NO_FIGURES = {
  thisMonth: { eaten: 0, frozen: 0, discarded: 0 },
  lastMonth: { eaten: 0, frozen: 0, discarded: 0 },
  rescuedThisWeek: 0,
  weekStreak: 0,
  weekKept: false,
  totalAdded: null,
};

/** The figures in a household that the version before this one saved. They count until the next
 * answer, so the update itself costs nobody their streak. */
export function earlierFigures(household: Household | undefined): Figures | undefined {
  const figures = household as (Household & Partial<Figures>) | undefined;
  const lastMonth = figures?.impactLastMonth?.month;
  return lastMonth
    ? { ...(figures as Household & Figures), month: addMonths(lastMonth, 1) }
    : undefined;
}

export function toHousehold(detail: ApiHousehold, meId: string): Household {
  const members: Member[] = [...detail.members]
    .sort((a, b) => a.joined_at.localeCompare(b.joined_at))
    .map((member, index) => ({
      id: member.user_id,
      name: member.display_name,
      initial: [...member.display_name.trim()][0]?.toUpperCase() ?? "?",
      hue: MEMBER_HUES[index % MEMBER_HUES.length] as MemberHue,
      role: member.role,
      isYou: member.user_id === meId,
    }));
  return {
    ...NO_FIGURES,
    id: detail.id,
    name: detail.name,
    role: detail.role,
    members,
    locations: [...detail.locations]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ id, name, kind, default_names }) => ({
        id,
        name,
        kind,
        defaultNames: default_names ?? undefined,
      })),
    needsInvite: detail.needs_invite,
    getsReceiptMail: detail.receipt_mail_at != null,
    autoAddEbons: detail.auto_add_ebons,
  };
}

function memberOf(household: Household, userId: string | null | undefined): Member | null {
  return household.members.find((m) => m.id === userId) ?? null;
}

/** Who did something, to name them. */
function memberRef(household: Household, userId: string | null): MemberRef | null {
  const member = memberOf(household, userId);
  return member ? { name: member.name, initial: member.initial, hue: member.hue } : null;
}

/** Who did something, for the avatar beside a row. Nobody for someone living alone: every row
 * would carry the same initial, which says nothing. */
function avatarOf(household: Household, userId: string | null): MemberRef | null {
  return household.members.length > 1 ? memberRef(household, userId) : null;
}

/** Its units are pieces or portions that go one at a time, not packs with a fill level. */
export function isCounted(food: Pick<FoodChoice, "homemade" | "packSize">): boolean {
  return food.homemade || food.packSize !== null;
}

/** The icon the server names, or none when this build does not have it, such as a newer one's. */
function foodIcon(name: string | null): FoodIconName | null {
  return name !== null && Object.hasOwn(FOOD_ICONS, name) ? (name as FoodIconName) : null;
}

/** The icon a custom food starts with before any household override. */
export function defaultCustomFoodIcon(
  category: Category | null | undefined,
  categoryIcon?: FoodIconName | null,
): FoodIconName | null {
  return category === "spices" ? (categoryIcon ?? "mortar-pestle") : null;
}

export function toFood(food: ApiFood, tiles?: ReadonlyMap<Category, TileHue>): FoodChoice {
  return {
    id: food.id,
    key: food.key,
    names: food.name,
    aliases: food.aliases,
    short: food.short,
    icon: foodIcon(food.icon),
    defaultIcon: foodIcon(food.default_icon ?? null),
    category: food.category,
    tile: tiles?.get(food.category) ?? "grey",
    locationKind: food.location_kind,
    defaultLocationId: food.default_location_id,
    predictions: food.predictions,
    kindDays: {},
    openedDays: food.opened_days,
    dateKind: food.date_kind,
    addCount: food.add_count,
    minQuantity: food.min_quantity,
    custom: food.custom,
    catalogMatchId: food.catalog_match_id,
    homemade: food.custom && food.category === "leftovers",
    variants: food.variants,
    needsVariant: food.needs_variant,
    packSize: food.pack_size ?? null,
    defaultPackSize: food.default_pack_size ?? food.pack_size ?? null,
    variantPackSizes: food.variant_pack_sizes ?? {},
    cadenceDays: food.cadence_days ?? null,
  };
}

/** A catalog category, with its icon checked against this build's icons. */
export type CategoryInfo = Omit<ApiCatalog["categories"][number], "icon"> & {
  icon: FoodIconName | null;
};

export function pendingCategory(
  command: Extract<Command, { type: "create_category" }>,
): CategoryInfo {
  const name = command.name.trim().replace(/\s+/gu, " ");
  return {
    key: command.id,
    name: { de: name, en: name },
    tile: "grey",
    icon: null,
    shelf_life_days: {},
    opened_days: null,
    date_kind: "best_before",
    location_kind: "pantry",
  };
}

export function toCategories(catalog: ApiCatalog, pending: readonly Command[]): CategoryInfo[] {
  const categories = catalog.categories.map((category) => ({
    ...category,
    icon: foodIcon(category.icon),
  }));
  const known = new Set(categories.map((category) => category.key));
  const queued: CategoryInfo[] = [];
  for (const command of pending) {
    if (command.type !== "create_category" || known.has(command.id)) continue;
    queued.push(pendingCategory(command));
    known.add(command.id);
  }
  queued.sort(
    (a, b) =>
      a.name.de.localeCompare(b.name.de, undefined, { sensitivity: "base" }) ||
      a.key.localeCompare(b.key),
  );
  return [...categories, ...queued];
}

/** A custom food that only exists in the outbox so far. Its estimates come from its category. */
export function toPendingFood(
  command: Extract<Command, { type: "create_food" }>,
  categories: readonly (Pick<CategoryInfo, "key" | "tile" | "shelf_life_days"> &
    Partial<Pick<CategoryInfo, "icon" | "opened_days">>)[] = [],
): FoodChoice {
  const category = categories.find((c) => c.key === command.category);
  const defaultIcon = defaultCustomFoodIcon(command.category, category?.icon);
  return {
    id: command.id,
    names: { de: command.name, en: command.name },
    aliases: [],
    short: shortNames(command.name),
    icon: foodIcon(command.icon ?? null) ?? defaultIcon,
    defaultIcon,
    category: command.category,
    tile: category?.tile ?? "grey",
    locationKind: command.location_kind,
    defaultLocationId: null,
    predictions: {},
    kindDays: category?.shelf_life_days ?? {},
    openedDays: category?.opened_days ?? null,
    dateKind: command.date_kind ?? "best_before",
    addCount: 0,
    minQuantity: command.category === "leftovers" ? 0 : 1,
    custom: true,
    homemade: command.category === "leftovers",
    variants: [],
    needsVariant: false,
    packSize: null,
    defaultPackSize: null,
    variantPackSizes: {},
    cadenceDays: null,
  };
}

/** What the outbox can change about a food before the server answers. */
export type FoodFacts = Pick<
  FoodChoice,
  "minQuantity" | "packSize" | "defaultPackSize" | "variantPackSizes" | "predictions"
> &
  Partial<Pick<FoodChoice, "category">>;

/** The layers with this place's changed. A place where nothing sets a shelf life is left out. */
function withLayers(
  { predictions }: FoodFacts,
  place: string,
  change: Partial<ShelfLifeLayers>,
): Predictions {
  const { [place]: current, ...rest } = predictions;
  const layers = { fixed: null, learned: null, built_in: null, ...current, ...change };
  return resolve(layers) ? { ...rest, [place]: layers } : rest;
}

/** A food's facts after one command: a new minimum, pack size, or shelf life in one place. */
export function applyFoodCommand<F extends FoodFacts>(
  foodId: string,
  facts: F,
  command: Command,
  snapshots?: ReadonlyMap<string, Snapshot>,
): F {
  const minimum = minimumChange(command, snapshots);
  if (minimum?.foodId === foodId) return { ...facts, minQuantity: minimum.quantity };
  if (!("food_id" in command) || command.food_id !== foodId) return facts;
  switch (command.type) {
    case "check_stock":
      return command.pack ? applyFoodCommand(foodId, facts, command.pack, snapshots) : facts;
    case "add": {
      if (!command.pack_size || !command.variant) return facts;
      return {
        ...facts,
        variantPackSizes: { ...facts.variantPackSizes, [command.variant]: command.pack_size },
      };
    }
    case "set_pack_size": {
      if (command.variant) {
        if (!command.pack_size) return facts;
        return {
          ...facts,
          variantPackSizes: { ...facts.variantPackSizes, [command.variant]: command.pack_size },
        };
      }
      if (command.keep_mode) {
        if (!command.pack_size) return facts;
        return {
          ...facts,
          defaultPackSize: command.pack_size,
          ...(facts.packSize !== null ? { packSize: command.pack_size } : {}),
        };
      }
      const prevPack = facts.packSize;
      const nextPack = command.pack_size ?? null;
      let minQuantity = facts.minQuantity;
      if (minQuantity > 0 && (prevPack === null) !== (nextPack === null)) {
        minQuantity =
          prevPack !== null && nextPack === null
            ? Math.ceil(minQuantity / prevPack)
            : Math.min(MAX_UNITS, minQuantity * (nextPack ?? 1));
      }
      return {
        ...facts,
        packSize: nextPack,
        defaultPackSize: nextPack ?? facts.defaultPackSize ?? prevPack,
        minQuantity,
      };
    }
    case "set_shelf_life":
      return {
        ...facts,
        predictions: withLayers(facts, command.location_id, { fixed: command.days }),
      };
    case "forget_shelf_life":
      return { ...facts, predictions: withLayers(facts, command.location_id, { learned: null }) };
    default:
      return facts;
  }
}

/** A food as the outbox will leave it: renamed, or with its facts changed. */
function withPending(
  food: FoodChoice,
  pending: readonly Command[],
  snapshots?: ReadonlyMap<string, Snapshot>,
): FoodChoice {
  let next = food;
  for (const command of pending) {
    next = applyFoodCommand(food.id, next, command, snapshots);
    const label = learnedDateKind(command);
    if (label?.foodId === food.id) next = { ...next, dateKind: label.dateKind };
    if (command.type === "rename_food" && command.food_id === food.id) {
      const name = command.name.trim();
      next = { ...next, names: { de: name, en: name }, catalogMatchId: null };
    }
    if (command.type === "set_food_icon" && command.food_id === food.id) {
      next = {
        ...next,
        icon:
          command.icon !== null
            ? foodIcon(command.icon)
            : (next.defaultIcon ?? defaultCustomFoodIcon(next.category)),
      };
    }
  }
  return next.names === food.names ? next : { ...next, short: shortNames(next.names.de) };
}

/** The household's frequent foods first, then the rest by how often they were added. */
export function toFoods(
  catalog: ApiCatalog,
  pending: readonly Command[] = [],
  snapshots?: ReadonlyMap<string, Snapshot>,
): FoodChoice[] {
  const rank = new Map(catalog.frequent.map((id, index) => [id, index]));
  const categories = toCategories(catalog, pending);
  const tiles = new Map(categories.map((c) => [c.key, c.tile]));
  const created = pending.flatMap((c) =>
    c.type === "create_food" ? [toPendingFood(c, categories)] : [],
  );
  const known = new Set(catalog.foods.map((f) => f.id));
  return [
    ...created.filter((f) => !known.has(f.id)),
    ...[...catalog.foods]
      .sort(
        (a, b) =>
          (rank.get(a.id) ?? Number.POSITIVE_INFINITY) -
            (rank.get(b.id) ?? Number.POSITIVE_INFINITY) ||
          b.add_count - a.add_count ||
          a.name.de.localeCompare(b.name.de),
      )
      .map((food) => toFood(food, tiles)),
  ].map((food) => withPending(food, pending, snapshots));
}

export function toStockItems(
  lots: readonly Lot[],
  foods: ReadonlyMap<string, FoodChoice>,
  household: Household,
): StockItem[] {
  return lots.flatMap((lot) => {
    const food = foods.get(lot.food_id);
    const location = household.locations.find((l) => l.id === lot.location_id);
    if (!food || !location) return [];
    return [
      {
        id: lotId(lot),
        key: keyOf(lot),
        foodId: lot.food_id,
        foodKey: food.key ?? null,
        names: food.names,
        short: food.short,
        icon: food.icon,
        variant: lot.variant ?? null,
        variants: food.variants,
        needsVariant: food.needsVariant,
        category: food.category,
        tile: food.tile,
        location,
        level: lot.level,
        units: lot.units,
        expiresOn: lot.expires_on,
        dateKind: lot.date_kind,
        openedOn: lot.opened_on,
        frozenOn: lot.frozen_on ?? null,
        needsReview: lot.needs_review,
        estimated: lot.estimated,
        homemade: food.homemade,
        counted: isCounted(food),
        missingBottles: lot.missing_bottles ?? 0,
        packSize:
          (lot.variant && food.variantPackSizes?.[lot.variant]) ||
          food.packSize ||
          food.defaultPackSize ||
          null,
        predictions: food.predictions,
        openedDays: food.openedDays,
        addedOn: localDate(lot.added_at),
        addedBy: avatarOf(household, lot.added_by),
        confirmedOn: localDate(lot.last_confirmed_at),
        confirmedAt: lot.last_confirmed_at,
        source: lot.barcode
          ? { source: "barcode", key: lot.barcode }
          : lot.receipt_text
            ? { source: "receipt_line", key: lot.receipt_text }
            : null,
      },
    ];
  });
}

/**
 * The links as they will be once the outbox is sent: a link replaces the one for its code or
 * line, and a forgotten one is gone.
 */
export function withPendingLinks(
  barcodes: readonly Alias[],
  lines: readonly ReceiptLink[],
  pending: readonly Command[],
  me: string | null,
): { barcodes: Alias[]; lines: ReceiptLink[] } {
  const codes = new Map(barcodes.map((alias) => [alias.barcode, alias]));
  const texts = new Map(lines.map((line) => [line.text, line]));
  for (const c of pending) {
    const linked = { linked_by: me, linked_at: c.occurred_at };
    if (c.type === "link_barcode") {
      codes.set(c.barcode, {
        barcode: c.barcode,
        food_id: c.food_id,
        variant: c.variant ?? null,
        pack_size: c.pack_size ?? null,
        picked: true,
        ...linked,
      });
    } else if (c.type === "link_receipt_text") {
      const before = texts.get(c.text);
      texts.set(c.text, {
        text: c.text,
        name: c.name ?? before?.name ?? null,
        store: c.store ?? before?.store ?? null,
        food_id: c.food_id,
        variant: c.variant ?? null,
        picked: c.picked ?? true,
        ...linked,
      });
    } else if (c.type === "forget_link") {
      if (c.source === "barcode") codes.delete(c.key);
      else texts.delete(c.key);
    }
  }
  return { barcodes: [...codes.values()], lines: [...texts.values()] };
}

/** The last digits of a code, enough to find it on the package. */
export function codeTail(barcode: string): string {
  return `…${barcode.slice(-4)}`;
}

/**
 * Every barcode and receipt line the household linked, the newest first. A link to a food this
 * phone does not know yet is left out until the catalog catches up.
 */
export function toRememberedLinks(
  barcodes: readonly Alias[],
  lines: readonly ReceiptLink[],
  foods: ReadonlyMap<string, FoodChoice>,
  household: Household,
): RememberedLink[] {
  const links: RememberedLink[] = [];
  for (const alias of barcodes) {
    const food = foods.get(alias.food_id);
    if (!food) continue;
    links.push({
      source: "barcode",
      key: alias.barcode,
      name: alias.variant ?? codeTail(alias.barcode),
      store: null,
      food,
      variant: alias.variant,
      packSize: alias.pack_size,
      linkedBy: memberRef(household, alias.linked_by),
      linkedAt: alias.linked_at,
      picked: true,
    });
  }
  for (const line of lines) {
    const food = line.food_id === null ? null : foods.get(line.food_id);
    if (food === undefined) continue;
    links.push({
      source: "receipt_line",
      key: line.text,
      name: line.name,
      store: line.store,
      food,
      variant: line.variant,
      packSize: null,
      linkedBy: memberRef(household, line.linked_by),
      linkedAt: line.linked_at,
      picked: line.picked,
    });
  }
  return links.sort((a, b) => Date.parse(b.linkedAt) - Date.parse(a.linkedAt));
}

export function shoppingId(key: {
  food_id?: string | null;
  text?: string | null;
  variant?: string | null;
}): string {
  if (key.food_id) {
    return key.variant ? `food:${key.food_id}|${key.variant}` : `food:${key.food_id}`;
  }
  return `text:${(key.text ?? "").toLowerCase()}`;
}

export function toShopping(
  entries: readonly ApiShoppingEntry[],
  foods: ReadonlyMap<string, FoodChoice>,
  household: Household,
  language: Language,
): ShoppingItem[] {
  const ordered = [...entries].sort((a, b) => {
    const byTime = Date.parse(a.added_at) - Date.parse(b.added_at);
    if (byTime) return byTime;
    const aId = shoppingId(a);
    const bId = shoppingId(b);
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });
  return ordered.map((entry) => {
    const food = entry.food_id ? foods.get(entry.food_id) : undefined;
    const variant = entry.variant ?? null;
    const baseName = food ? food.names[language] || food.names.de : (entry.text ?? "");
    return {
      id: shoppingId(entry),
      name: food ? lotName(baseName, food, variant, language) : baseName,
      foodId: entry.food_id,
      variant,
      text: entry.text,
      units: entry.quantity,
      source: entry.auto ? "auto" : "manual",
      addedBy: avatarOf(household, entry.added_by),
      checked: entry.checked_at !== null,
      claimedBy: memberOf(household, entry.claimed_by),
    };
  });
}

/** The members at the store, the first to start first. A trip of someone who left is gone. */
export function toTrips(trips: readonly ApiTrip[], household: Household): ShoppingTrip[] {
  return trips.flatMap((trip) => {
    const member = memberOf(household, trip.user_id);
    return member ? [{ member, startedAt: trip.started_at }] : [];
  });
}

const HISTORY_KIND: Partial<Record<ApiEvent["kind"], HistoryKind>> = {
  add: "added",
  open: "opened",
  set_level: "level_set",
  use_up: "used_up",
  discard: "discarded",
  gone: "gone",
  freeze: "frozen",
  set_expiry: "expiry_set",
  confirm: "confirmed",
  move: "moved",
};

function eventLocation(command: Command): string | null {
  if (command.type === "add") return command.location_id;
  if (command.type === "freeze" || command.type === "move") return command.to_location_id;
  return "lot" in command ? command.lot.location_id : null;
}

export function toHistory(events: readonly ApiEvent[], household: Household): HistoryEntry[] {
  return events.flatMap((event) => {
    const kind = HISTORY_KIND[event.kind];
    if (!kind || event.undone) return [];
    const locationId = eventLocation(event.command);
    return [
      {
        id: event.id,
        kind,
        on: localDate(event.occurred_at),
        by: avatarOf(household, event.user_id),
        location: household.locations.find((l) => l.id === locationId)?.name ?? "",
        level: event.command.type === "set_level" ? event.command.level : null,
      },
    ];
  });
}

function offeredFoodId(match: ApiReceipt["items"][number]["match"]): string | null {
  if (match.type === "known") return match.food_id;
  if (match.type === "suggested") return match.food_ids[0] ?? null;
  return null;
}

function matchedFood(
  resolution: Resolution,
  foods: ReadonlyMap<string, FoodChoice>,
): FoodMatch | null {
  if (resolution.type === "unknown") return null;
  const food = foods.get(offeredFoodId(resolution) ?? "");
  if (!food) return null;
  return {
    kind: resolution.type,
    food,
    variant: resolution.type === "known" ? resolution.variant : null,
  };
}

/**
 * "10 Stück", "10stk", "6er-Pack", "6 pcs" or beverage multipacks like "6x1,5L" / "12x0,75l"
 * in a quantity or printed line: how many pieces a pack holds. Plain weights and volumes say nothing.
 */
export function piecesIn(text: string | null | undefined): number | null {
  if (!text) return null;
  const pieces =
    /(?<![\d\p{L}.,])(\d{1,2})\s*(?:stück|stk\.?|st\.(?!\p{L})|st(?![\p{L}\d])|er(?:\s*-?\s*pack)?(?![\p{L}\d])|pcs|pc(?![\p{L}\d])|pieces|eier|eggs|x(?![\p{L}\d])|x\s*\d+(?:[.,]\d+)?\s*(?:m?l|cl)(?![\p{L}\d]))/iu.exec(
      text,
    )?.[1];
  return pieces && Number(pieces) > 0 ? Number(pieces) : null;
}

function toUnknownHint(resolution: Resolution): UnknownHint {
  if (resolution.type !== "unknown") {
    return { suggestedCategory: null, suggestedName: null, suggestedVariant: null };
  }
  return {
    suggestedCategory: resolution.suggested_category ?? null,
    suggestedName: resolution.suggested_name ?? null,
    suggestedVariant: variantFrom(resolution.suggested_variant) || null,
  };
}

export function toScanResult(
  resolution: Resolution,
  barcode: string,
  foods: ReadonlyMap<string, FoodChoice>,
): ScanResult {
  const productName = resolution.type === "known" ? null : (resolution.product?.name ?? null);
  const match = matchedFood(resolution, foods);
  if (!match) return { kind: "unknown", barcode, productName, ...toUnknownHint(resolution) };
  const packSize =
    resolution.type === "known"
      ? (resolution.pack_size ?? null)
      : (piecesIn(resolution.product?.quantity) ?? piecesIn(resolution.product?.name));
  return { ...match, barcode, productName, packSize };
}

export function toReceipt(
  { items, missing, total_cents, store, capture_id, waiting_id, recent_adds, photos }: ApiReceipt,
  foods: ReadonlyMap<string, FoodChoice>,
  links: readonly Extract<Command, { type: "link_receipt_text" }>[] = [],
): Receipt {
  return {
    items: items.map((item): ReceiptItem => {
      const { text, name, units, match, unit_price_cents, edits, boxes, manual } = item;
      const offered = {
        kind: match.type,
        foodId: offeredFoodId(match),
        variant: match.type === "known" ? match.variant : null,
        units,
      };
      const row = {
        text,
        name,
        units,
        offered,
        unitPriceCents: unit_price_cents ?? null,
        ...(edits && { edits, editedFood: edits.food_id ? foods.get(edits.food_id) : undefined }),
        ...(boxes && { boxes }),
        ...(manual && { manual }),
      };
      const linked = links.findLast((link) => link.text === text);
      if (linked) {
        if (linked.food_id === null) return { ...row, match: { kind: "not_food" } };
        const food = foods.get(linked.food_id);
        if (food)
          return { ...row, match: { kind: "known", food, variant: linked.variant ?? null } };
      }
      return {
        ...row,
        match:
          match.type === "not_food"
            ? { kind: "not_food" }
            : (matchedFood(match, foods) ?? { kind: "unknown", ...toUnknownHint(match) }),
      };
    }),
    incomplete: missing && {
      missing,
      totalCents: total_cents ?? null,
      photos: photos && waiting_id ? { kind: "saved", receiptId: waiting_id, ids: photos } : null,
    },
    store,
    ...(recent_adds ? { recentAdds: recent_adds } : {}),
    captureId: capture_id ?? null,
    waitingId: waiting_id ?? null,
  };
}

export function toWaitingReceipt(receipt: ApiWaitingReceipt): WaitingReceipt {
  return {
    id: receipt.id,
    store: receipt.store,
    receivedAt: receipt.received_at,
    lines: receipt.lines,
  };
}
