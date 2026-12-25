import {
  hashKey,
  type QueryClient,
  type QueryKey,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { shutdownAnalytics } from "../analytics/posthog";
import { applyAppBadge } from "../pwa/badge";
import { releasePreviousDevice } from "../pwa/push";
import { toRecipes } from "../recipes/model";
import {
  type Category,
  type FoodChoice,
  type HomeIcon,
  type Household,
  householdShelfLives,
  type IsoDate,
  type Language,
  type LocationKind,
  type Me,
  type Receipt,
  type Remembered,
  type RememberedLink,
  type ScanResult,
  type ShoppingTrip,
  type WaitingReceipt,
} from "../ui/model";
import { useLanguage, useName } from "../ui/parts";
import type { DeleteFoodCommand } from "./commands";
import type { CategoryInfo, FoodFacts } from "./map";
import {
  toCategories,
  toFoods,
  toHistory,
  toHousehold,
  toMe,
  toReceipt,
  toRememberedLinks,
  toScanResult,
  toShopping,
  toStockItems,
  toTrips,
  toWaitingReceipt,
  withPendingLinks,
} from "./map";
import { applyAll, prepareBatch } from "./optimistic";
import { type Outcome, outcomeOf } from "./outcome";
import type {
  Alias,
  ApiCatalog,
  ApiHousehold,
  ApiReceiptShortcutLink,
  ApiReviewedLine,
  ApiStock,
  Command,
  ReceiptLink,
  Role,
  SpeisData,
} from "./speis";
import { keys, type Sync } from "./sync";

export { keys };

export type Speis = { data: SpeisData; sync: Sync; close: () => Promise<void> };

export const SpeisContext = createContext<Speis | null>(null);

export function useSpeis(): Speis {
  const speis = useContext(SpeisContext);
  if (!speis) throw new Error("useSpeis needs a SpeisContext provider");
  return speis;
}

export function useData(): SpeisData {
  return useSpeis().data;
}

/** A change that is shown at once and sent later: `save` sends it, `undo` takes it back. */
export type Deferred = { save: () => Promise<Outcome>; undo: () => void };

/** Calls `then` once the server has answered the query again, or nobody needs it any more. */
function onNextAnswer(client: QueryClient, queryHash: string, then: () => void) {
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== queryHash) return;
    const answered =
      event.type === "updated" && event.action.type === "success" && !event.action.manual;
    if (!answered && event.type !== "removed") return;
    stop();
    then();
  });
}

/**
 * Changes a page shows while their toast still offers to undo them, each made to the data of one
 * query. They stay out of the cache, which holds only what the server said, and each reader makes
 * them to that. So an answer that arrives in the meantime cannot bring back what someone just
 * removed.
 */
function unsavedChanges<T>() {
  type Unsaved = { queryHash: string; change: (shown: T) => T };
  let list: readonly Unsaved[] = [];
  const readers = new Set<() => void>();
  const update = (next: typeof list) => {
    list = next;
    for (const read of readers) read();
  };
  return {
    list: () => list,
    subscribe(read: () => void) {
      readers.add(read);
      return () => void readers.delete(read);
    },
    add(
      client: QueryClient,
      queryKey: QueryKey,
      change: (shown: T) => T,
      request: () => Promise<unknown>,
    ): Deferred {
      const unsaved = { queryHash: hashKey(queryKey), change };
      const drop = () => update(list.filter((other) => other !== unsaved));
      const ask = () => void client.invalidateQueries({ queryKey, exact: true });
      const undo = () => {
        drop();
        ask();
      };
      update([...list, unsaved]);
      const save = async () => {
        const outcome = await outcomeOf(request);
        if (outcome.kind === "unknown") {
          // The server may have it. It stays as it is shown until the server says what holds.
          onNextAnswer(client, unsaved.queryHash, drop);
          ask();
          return outcome;
        }
        if (outcome.kind === "saved")
          client.setQueryData<T>(queryKey, (saved) => saved && change(saved));
        undo();
        return outcome;
      };
      return { save, undo };
    },
  };
}

const unsavedHouseholds = unsavedChanges<Household>();
const unsavedMe = unsavedChanges<Me | null>();
const unsavedMailboxes = unsavedChanges<string[]>();
const unsavedReceipts = unsavedChanges<WaitingReceipt[]>();
const unsavedAddresses = unsavedChanges<string | null>();
const unsavedShortcuts = unsavedChanges<ApiReceiptShortcutLink>();

/** The unsaved changes to a query's data: `pending` when there are any, `apply` makes them. */
function useUnsaved<T>(
  { subscribe, list }: ReturnType<typeof unsavedChanges<T>>,
  queryKey: QueryKey,
) {
  const all = useSyncExternalStore(subscribe, list, list);
  const queryHash = hashKey(queryKey);
  return useMemo(() => {
    const changes = all.filter((unsaved) => unsaved.queryHash === queryHash);
    return {
      pending: changes.length > 0,
      apply: (saved: T) => changes.reduce((shown, { change }) => change(shown), saved),
    };
  }, [all, queryHash]);
}

export const meQuery = (data: SpeisData) =>
  queryOptions({
    queryKey: keys.me,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => (query.state.data ? 60_000 : false),
    queryFn: async () => {
      const me = await data.me();
      return me ? toMe(me) : null;
    },
  });

export const householdQuery = (speis: Speis, queryClient: QueryClient, householdId: string) =>
  queryOptions({
    queryKey: keys.household(householdId),
    queryFn: async () => {
      const [detail, stats, me] = await Promise.all([
        speis.data.household(householdId),
        speis.data.stats(householdId).catch(() => undefined),
        queryClient.ensureQueryData(meQuery(speis.data)),
      ]);
      return toHousehold(detail, stats, me?.id ?? "");
    },
    refetchOnMount: "always",
  });

const stockQuery = ({ sync }: Speis, householdId: string) =>
  queryOptions({
    queryKey: keys.stock(householdId),
    queryFn: () => sync.stock(householdId),
    refetchOnMount: "always",
  });

const foodsQuery = ({ data }: Speis, householdId: string) =>
  queryOptions({
    queryKey: keys.foods(householdId),
    queryFn: () => data.foods(householdId),
    staleTime: 60_000,
  });

export function useMe() {
  const { apply } = useUnsaved(unsavedMe, keys.me);
  return useQuery({ ...meQuery(useData()), select: apply });
}

export function useHousehold(householdId: string) {
  const language = useLanguage();
  const { apply } = useUnsaved(unsavedHouseholds, keys.household(householdId));
  return useQuery({
    ...householdQuery(useSpeis(), useQueryClient(), householdId),
    select: useCallback(
      (saved: Household): Household => {
        const household = apply(saved);
        return {
          ...household,
          locations: household.locations.map((place) =>
            place.defaultNames ? { ...place, name: place.defaultNames[language] } : place,
          ),
        };
      },
      [language, apply],
    ),
  });
}

/** The commands for this household the server does not have yet. */
export function usePending(householdId: string): Command[] {
  const { sync } = useSpeis();
  const entries = useSyncExternalStore(sync.subscribe, sync.entries);
  return useMemo(
    () => entries.filter((e) => e.householdId === householdId).map((e) => e.command),
    [entries, householdId],
  );
}

export function usePendingCount(): number {
  const { sync } = useSpeis();
  return useSyncExternalStore(sync.subscribe, sync.entries).length;
}

export function useFoods(householdId: string) {
  const speis = useSpeis();
  const query = useQuery(foodsQuery(speis, householdId));
  const catalog = query.data;
  const pending = usePending(householdId);
  const data = useMemo(
    () => (catalog ? toFoods(catalog, pending, speis.sync.snapshots) : undefined),
    [catalog, pending, speis.sync.snapshots],
  );
  return { data, catalog, query };
}

/** Loads the foods as `useFoods` has them, for a choice that cannot wait for the next render:
 * the catalog once it has arrived, with the outbox on top. */
export function useLoadFoods(householdId: string) {
  const speis = useSpeis();
  const queryClient = useQueryClient();
  return useCallback(async (): Promise<FoodChoice[]> => {
    const catalog = await queryClient.ensureQueryData(foodsQuery(speis, householdId));
    const pending = speis.sync
      .entries()
      .filter((e) => e.householdId === householdId)
      .map((e) => e.command);
    return toFoods(catalog, pending, speis.sync.snapshots);
  }, [speis, queryClient, householdId]);
}

export function useWaste(householdId: string, month: string) {
  const { data } = useSpeis();
  return useQuery({
    queryKey: keys.waste(householdId, month),
    queryFn: () => data.waste(householdId, month),
  });
}

export function useImpact(householdId: string, range: "month" | "3m" | "year", month?: IsoDate) {
  const { data } = useSpeis();
  return useQuery({
    queryKey: keys.impact(householdId, range, month),
    queryFn: () => data.impact(householdId, range, month),
    // Home shows the report beside the household's own figures, which are read on every visit.
    // A copy restored from the cache a moment ago would contradict them.
    refetchOnMount: "always",
  });
}

/** The catalog's categories with their rough estimates, for naming a new food. */
export function useCategories(householdId: string): CategoryInfo[] | undefined {
  const catalog = useQuery(foodsQuery(useSpeis(), householdId)).data;
  const pending = usePending(householdId);
  return useMemo(() => (catalog ? toCategories(catalog, pending) : undefined), [catalog, pending]);
}

export function useCategoryMap(
  householdId: string,
): ReadonlyMap<Category, CategoryInfo> | undefined {
  const categories = useCategories(householdId);
  return useMemo(
    () => (categories ? new Map(categories.map((entry) => [entry.key, entry])) : undefined),
    [categories],
  );
}

export function useCategoryName(householdId: string): (key: Category) => string {
  const { t } = useTranslation();
  const name = useName();
  const categories = useCategoryMap(householdId);
  return useCallback(
    (key: Category) => {
      const category = categories?.get(key);
      return category ? name(category.name) : t("inventory.categoryLabel");
    },
    [categories, name, t],
  );
}

function useFoodIndex(householdId: string) {
  const { data, catalog } = useFoods(householdId);
  const foods = useMemo(() => data && new Map(data.map((food) => [food.id, food])), [data]);
  return { foods, catalog };
}

export function useFoodMap(householdId: string): ReadonlyMap<string, FoodChoice> | undefined {
  return useFoodIndex(householdId).foods;
}

/** The household's freezers, for the stock rules on the phone. */
function freezersOf(household: Household | undefined): ReadonlySet<string> {
  return new Set(
    household?.locations.filter((place) => place.kind === "freezer").map((place) => place.id),
  );
}

function foodFacts(catalog: ApiCatalog | undefined) {
  return new Map<string, FoodFacts>(
    (catalog?.foods ?? []).map((f) => [
      f.id,
      {
        category: f.category,
        minQuantity: f.min_quantity,
        packSize: f.pack_size ?? null,
        defaultPackSize: f.default_pack_size ?? f.pack_size ?? null,
        variantPackSizes: f.variant_pack_sizes ?? {},
        predictions: f.predictions,
      },
    ]),
  );
}

/** The server's stock with every command still in the outbox applied on top. */
function useOptimisticStock(householdId: string) {
  const speis = useSpeis();
  const server = useQuery(stockQuery(speis, householdId)).data;
  const pending = usePending(householdId);
  const { foods, catalog } = useFoodIndex(householdId);
  const household = useHousehold(householdId).data;
  const actor = useMe().data?.id ?? "";
  const stock = useMemo(() => {
    if (!server || !pending.length) return server;
    return applyAll(server, pending, {
      actor,
      foods: foodFacts(catalog),
      snapshots: speis.sync.snapshots,
      freezers: freezersOf(household),
    });
  }, [server, pending, catalog, household, actor, speis.sync.snapshots]);
  return { stock, foods, household };
}

export function useStock(householdId: string) {
  const { stock, foods, household } = useOptimisticStock(householdId);
  const data = useMemo(
    () => (stock && foods && household ? toStockItems(stock.lots, foods, household) : undefined),
    [stock, foods, household],
  );
  return { data, isPending: data === undefined };
}

export function useShopping(householdId: string) {
  const { stock, foods, household } = useOptimisticStock(householdId);
  const language = useLanguage();
  const data = useMemo(
    () =>
      stock && foods && household
        ? toShopping(stock.shopping, foods, household, language)
        : undefined,
    [stock, foods, household, language],
  );
  return { data, isPending: data === undefined };
}

/** How often a screen that follows a running trip asks for the list again. */
const TRIP_REFETCH_MS = 10_000;

/**
 * The members at the store and your own trip. Starting or ending one needs the network.
 *
 * With `live`, while any trip runs, the list is fetched again every 10 seconds while the screen
 * is visible and whenever the app comes back to the front, so what the others add or claim shows
 * on the shopper's phone, and the household is fetched again on mount.
 */
export function useTrips(householdId: string, { live = false }: { live?: boolean } = {}) {
  const speis = useSpeis();
  const running = (trips: unknown[] | undefined) => live && (trips?.length ?? 0) > 0;
  const server = useQuery({
    ...stockQuery(speis, householdId),
    refetchInterval: (query) => (running(query.state.data?.trips) ? TRIP_REFETCH_MS : false),
    refetchOnWindowFocus: (query) => (running(query.state.data?.trips) ? "always" : true),
  }).data;
  // Trips and claims name members, so a member who joined since the last visit must be known.
  const household = useQuery({
    ...householdQuery(speis, useQueryClient(), householdId),
    refetchOnMount: live ? "always" : true,
  }).data;
  // A stock cached by an older build has no trips.
  const apiTrips = server?.trips;
  const trips = useMemo(
    (): ShoppingTrip[] => (apiTrips && household ? toTrips(apiTrips, household) : []),
    [apiTrips, household],
  );
  const actions = useMemo(() => {
    const then = (call: (householdId: string) => Promise<void>) => async () => {
      await call(householdId);
      await speis.sync.stock(householdId);
    };
    return { start: then(speis.data.startTrip), end: then(speis.data.endTrip) };
  }, [speis, householdId]);
  return { trips, mine: trips.find((trip) => trip.member.isYou), ...actions };
}

/** Independent saves can finish in any order. Merge only the fields this response confirms. */
export function createMembershipSaver(
  data: Pick<SpeisData, "updateMembership">,
  client: QueryClient,
  householdId: string,
) {
  let pending = 0;
  return async (changes: Parameters<SpeisData["updateMembership"]>[1]) => {
    pending++;
    try {
      const me = toMe(await data.updateMembership(householdId, changes));
      const saved = me.households.find((h) => h.id === householdId);
      if (!saved) return;
      client.setQueryData<Me | null>(keys.me, (current) =>
        current?.id === me.id
          ? {
              ...current,
              households: current.households.map((h) =>
                h.id === householdId
                  ? {
                      ...h,
                      ...(changes.notify_trips !== undefined
                        ? { notifyTrips: saved.notifyTrips }
                        : {}),
                      ...(changes.notify_expiry !== undefined
                        ? { notifyExpiry: saved.notifyExpiry }
                        : {}),
                      ...(changes.expiry_warning_days !== undefined
                        ? { expiryWarningDays: saved.expiryWarningDays }
                        : {}),
                      ...(changes.notify_check !== undefined
                        ? { notifyCheck: saved.notifyCheck }
                        : {}),
                      ...(changes.check_every_days !== undefined
                        ? { checkEveryDays: saved.checkEveryDays }
                        : {}),
                      ...(changes.combine_check_with_expiry !== undefined
                        ? { combineCheckWithExpiry: saved.combineCheckWithExpiry }
                        : {}),
                      ...(changes.notify_freezer !== undefined
                        ? { notifyFreezer: saved.notifyFreezer }
                        : {}),
                      ...(changes.freezer_after_months !== undefined
                        ? { freezerAfterMonths: saved.freezerAfterMonths }
                        : {}),
                      ...(changes.freezer_every_days !== undefined
                        ? { freezerEveryDays: saved.freezerEveryDays }
                        : {}),
                      ...(changes.notify_receipts !== undefined
                        ? { notifyReceipts: saved.notifyReceipts }
                        : {}),
                      ...(changes.receipt_push_silent !== undefined
                        ? { receiptPushSilent: saved.receiptPushSilent }
                        : {}),
                      ...(changes.show_after_shop !== undefined
                        ? { showAfterShop: saved.showAfterShop }
                        : {}),
                      ...(changes.check_reminder_delay_minutes !== undefined
                        ? { checkReminderDelayMinutes: saved.checkReminderDelayMinutes }
                        : {}),
                      ...(changes.icon !== undefined ? { icon: saved.icon } : {}),
                    }
                  : h,
              ),
            }
          : current,
      );
    } finally {
      if (--pending === 0) {
        void client.invalidateQueries({ queryKey: keys.me });
        // Muting a household's expiry reminders ends its check offer.
        void client.invalidateQueries({ queryKey: ["firstCheck"] });
      }
    }
  };
}

export function useUpdateMembership(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  return useMemo(
    () => createMembershipSaver(data, queryClient, householdId),
    [data, queryClient, householdId],
  );
}

/** The household's recipes with the outbox's saves and deletes applied. */
export function useRecipes(householdId: string) {
  const { data: api, sync } = useSpeis();
  const server = useQuery({
    queryKey: keys.recipes(householdId),
    queryFn: async () => {
      await sync.settled();
      return api.recipes(householdId);
    },
    refetchOnMount: "always",
  }).data;
  const pending = usePending(householdId);
  const data = useMemo(() => (server ? toRecipes(server, pending) : undefined), [server, pending]);
  return { data, isPending: data === undefined };
}

export function useHistory(householdId: string, foodId: string) {
  const data = useData();
  const household = useHousehold(householdId).data;
  return useQuery({
    queryKey: keys.history(householdId, foodId),
    queryFn: () => data.events(householdId, foodId),
    select: (page) => household && toHistory(page.events, household),
  });
}

export function useDeleteFood(householdId: string) {
  const { sync } = useSpeis();
  return useMutation({
    networkMode: "always",
    mutationFn: (command: DeleteFoodCommand | "refresh") => sync.deleteFood(householdId, command),
  });
}

/**
 * Sends commands through the outbox. Each one shows at once; `undo` takes one back, before or
 * after the server has it.
 */
export function useCommands(householdId: string) {
  const { sync } = useSpeis();
  const queryClient = useQueryClient();
  const actor = useMe().data?.id ?? "";
  const send = useCallback(
    (...commands: Command[]) => {
      // Read the outbox at dispatch time, including earlier sends in the same render.
      const server = queryClient.getQueryData<ApiStock>(keys.stock(householdId));
      if (!server) {
        sync.enqueue(
          householdId,
          commands.map((command) => ({ command })),
        );
        return;
      }
      const pending = sync
        .entries()
        .filter((e) => e.householdId === householdId)
        .map((e) => e.command);
      const catalog = queryClient.getQueryData<ApiCatalog>(keys.foods(householdId));
      const household = queryClient.getQueryData<Household>(keys.household(householdId));
      const context = {
        actor,
        foods: foodFacts(catalog),
        snapshots: sync.snapshots,
        freezers: freezersOf(household),
      };
      sync.enqueue(householdId, prepareBatch(server, commands, context, pending));
    },
    [sync, householdId, queryClient, actor],
  );
  const undo = useCallback(
    (commandId: string) => sync.undo(householdId, commandId),
    [sync, householdId],
  );
  return { send, undo };
}

/**
 * Every code and line the household linked, the newest first, with the outbox applied. It asks
 * the server again whenever it is shown: a fix from a lot changes a link the phone cannot work
 * out itself.
 */
export function useRememberedLinks(householdId: string): RememberedLink[] | undefined {
  const speis = useSpeis();
  const barcodes = useQuery({
    queryKey: keys.barcodes(householdId),
    queryFn: () => speis.data.barcodes(householdId),
    staleTime: 5 * 60_000,
    refetchOnMount: "always",
  }).data;
  const lines = useQuery({
    queryKey: keys.receiptLinks(householdId),
    queryFn: () => speis.data.receiptLinks(householdId),
    refetchOnMount: "always",
  }).data;
  const pending = usePending(householdId);
  const me = useMe().data?.id ?? null;
  const foods = useFoodMap(householdId);
  const household = useHousehold(householdId).data;
  return useMemo(() => {
    if (!barcodes || !lines || !foods || !household) return undefined;
    const links = withPendingLinks(barcodes, lines, pending, me);
    return toRememberedLinks(links.barcodes, links.lines, foods, household);
  }, [barcodes, lines, pending, me, foods, household]);
}

/**
 * What Speis remembers, with the outbox applied: every linked code and receipt line, then every
 * shelf life the household fixed or Speis learned from its dates.
 */
export function useRemembered(householdId: string): Remembered[] | undefined {
  const links = useRememberedLinks(householdId);
  const foods = useFoods(householdId).data;
  const household = useHousehold(householdId).data;
  return useMemo(
    () =>
      links &&
      foods &&
      household && [
        ...links.map((link) => ({
          kind: link.source,
          key: `${link.source}:${link.key}`,
          food: link.food,
          link,
        })),
        ...householdShelfLives(foods, household.locations).map((shelfLife) => ({
          kind: "shelf_life" as const,
          key: `shelf_life:${shelfLife.food.id}:${shelfLife.location.id}`,
          food: shelfLife.food,
          shelfLife,
        })),
      ],
    [links, foods, household],
  );
}

/** The household's linked barcodes, with the ones still in the outbox applied. */
export function useBarcodeLinks(householdId: string): Alias[] {
  const speis = useSpeis();
  const meId = useMe().data?.id ?? null;
  const aliases = useQuery({
    queryKey: keys.barcodes(householdId),
    queryFn: () => speis.data.barcodes(householdId),
    staleTime: 5 * 60_000,
  }).data;
  const pending = usePending(householdId);
  return useMemo(
    () => withPendingLinks(aliases ?? [], [], pending, meId).barcodes,
    [aliases, pending, meId],
  );
}

/** The household's linked receipt lines, with the ones still in the outbox applied. */
export function useReceiptLinks(householdId: string): ReceiptLink[] {
  const speis = useSpeis();
  const meId = useMe().data?.id ?? null;
  const lines = useQuery({
    queryKey: keys.receiptLinks(householdId),
    queryFn: () => speis.data.receiptLinks(householdId),
    staleTime: 5 * 60_000,
  }).data;
  const pending = usePending(householdId);
  return useMemo(
    () => withPendingLinks([], lines ?? [], pending, meId).lines,
    [lines, pending, meId],
  );
}

/** Known barcodes answer offline. Others ask the server, and count as unknown when it is away. */
export function useResolveBarcode(householdId: string) {
  const speis = useSpeis();
  const links = useBarcodeLinks(householdId);
  const foods = useFoodMap(householdId);
  return useCallback(
    async (barcode: string): Promise<ScanResult> => {
      const map = foods ?? new Map<string, FoodChoice>();
      const linked = links.findLast((link) => link.barcode === barcode);
      const linkedFood = linked ? map.get(linked.food_id) : undefined;
      if (linked && linkedFood) {
        const { variant, pack_size: packSize } = linked;
        return { kind: "known", barcode, food: linkedFood, variant, productName: null, packSize };
      }
      try {
        const resolution = await speis.data.resolveBarcode(householdId, barcode);
        return toScanResult(resolution, barcode, map);
      } catch {
        return { kind: "unknown", barcode, productName: null };
      }
    },
    [speis, householdId, links, foods],
  );
}

/**
 * A receipt to read: a PDF, a photo of a paper receipt or screenshots of one in order, or a
 * waiting receipt. The server keeps every upload with lines waiting until it is added or thrown
 * away, so a reload or a closed app loses nothing.
 */
export type ReceiptUpload =
  | { kind: "pdf"; file: Blob }
  | { kind: "photo"; files: Blob[] }
  | { kind: "waiting"; id: string };

/**
 * Reads a receipt on the server once the outbox has been sent, so the server has applied every
 * link made so far, then maps it with the foods as they are when the answer arrives, waiting for
 * the catalog if it is not loaded yet. A line linked in a command still in the outbox is known.
 */
export function useReadReceipt(householdId: string) {
  const speis = useSpeis();
  const queryClient = useQueryClient();
  return useCallback(
    async (upload: ReceiptUpload): Promise<Receipt> => {
      await speis.sync.flush();
      const answer =
        upload.kind === "pdf"
          ? await speis.data.readReceipt(householdId, upload.file)
          : upload.kind === "photo"
            ? await speis.data.readReceiptPhoto(householdId, upload.files)
            : await speis.data.openWaitingReceipt(householdId, upload.id);
      if (upload.kind !== "waiting" && answer.waiting_id) {
        void queryClient.invalidateQueries({ queryKey: keys.waitingReceipts(householdId) });
      }
      const catalog = await queryClient.ensureQueryData(foodsQuery(speis, householdId));
      const pending = speis.sync
        .entries()
        .filter((e) => e.householdId === householdId)
        .map((e) => e.command);
      const map = new Map(toFoods(catalog, pending).map((f) => [f.id, f]));
      const links = pending.flatMap((c) => (c.type === "link_receipt_text" ? [c] : []));
      return toReceipt(answer, map, links);
    },
    [speis, queryClient, householdId],
  );
}

export function useMailFailures(householdId: string) {
  const data = useData();
  const client = useQueryClient();
  const queryKey = ["mailFailures", householdId] as const;
  const { data: failures = [] } = useQuery({
    queryKey,
    queryFn: () => data.mailFailures(householdId),
    refetchOnMount: "always",
  });
  async function dismiss(id: string) {
    await data.dismissFailure(householdId, id);
    await client.cancelQueries({ queryKey });
    client.setQueryData<typeof failures>(queryKey, (rows) => rows?.filter((row) => row.id !== id));
  }
  return { failures, dismiss };
}

/** The receipts waiting to be added or thrown away. One added in a command still in the
 * outbox is gone already, offline too. */
export function useWaitingReceipts(householdId: string) {
  const data = useData();
  const pending = usePending(householdId);
  const { apply } = useUnsaved(unsavedReceipts, keys.waitingReceipts(householdId));
  const taken = useMemo(
    () => new Set(pending.flatMap((c) => (c.type === "take_receipt" ? [c.receipt_id] : []))),
    [pending],
  );
  return useQuery({
    queryKey: keys.waitingReceipts(householdId),
    queryFn: async () => (await data.waitingReceipts(householdId)).map(toWaitingReceipt),
    refetchOnMount: "always",
    select: (receipts) => {
      const shown = apply(receipts);
      return taken.size === 0 ? shown : shown.filter((receipt) => !taken.has(receipt.id));
    },
  });
}

/** Takes a waiting receipt off the list at once. `save` deletes it for everyone. */
export function useThrowAwayReceipt(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  return useCallback(
    (receiptId: string) =>
      unsavedReceipts.add(
        queryClient,
        keys.waitingReceipts(householdId),
        (receipts) => receipts.filter((receipt) => receipt.id !== receiptId),
        () => data.throwAwayReceipt(householdId, receiptId),
      ),
    [data, queryClient, householdId],
  );
}

/**
 * Sends how the member left each line of a collected receipt photo, for training. It goes once,
 * without waiting: a review that fails to arrive is lost, and nothing the member sees changes.
 */
export function useReviewCapture(householdId: string) {
  const data = useData();
  return useCallback(
    (captureId: string, lines: ApiReviewedLine[]) => {
      void data.reviewCapture(householdId, captureId, lines).catch(() => undefined);
    },
    [data, householdId],
  );
}

/** The household's receipt address, made on first view. Null while the server has none. `pending`
 * from `replace` on, until it is undone or the server has said which address holds. */
export function useReceiptAddress(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  const queryKey = keys.receiptAddress(householdId);
  const { pending } = useUnsaved(unsavedAddresses, queryKey);
  const address = useQuery({ queryKey, queryFn: () => data.receiptAddress(householdId) });
  const replace = () =>
    unsavedAddresses.add(
      queryClient,
      queryKey,
      (old) => old,
      async () => {
        queryClient.setQueryData(queryKey, await data.newReceiptAddress(householdId));
        void queryClient.resetQueries({ queryKey: keys.forwardingRequests(householdId) });
      },
    );
  return { address: address.data, replace, pending };
}

/** The signed-in member's personal link for this household. `pending` from `replace` on, until it
 * is undone or the server has said which link holds. */
export function useReceiptShortcut(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  const queryKey = keys.receiptShortcut(householdId);
  const { pending } = useUnsaved(unsavedShortcuts, queryKey);
  const shortcut = useQuery({ queryKey, queryFn: () => data.receiptShortcut(householdId) });
  const replace = () =>
    unsavedShortcuts.add(
      queryClient,
      queryKey,
      (old) => old,
      async () => queryClient.setQueryData(queryKey, await data.newReceiptShortcut(householdId)),
    );
  return { shortcut, replace, pending };
}

/** Mail services that ask a member to confirm forwarding to the receipt address, newest first.
 * Done drops one for everyone. */
export function useForwardingRequests(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  const key = keys.forwardingRequests(householdId);
  const requests = useQuery({
    queryKey: key,
    queryFn: () => data.forwardingRequests(householdId),
    refetchOnMount: "always",
  });
  const done = useMutation({
    mutationFn: (requestId: string) => data.forwardingDone(householdId, requestId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  return { requests: requests.data ?? [], done };
}

/** The caller's other mailboxes, such as one at web.de, whose mail counts as theirs at the
 * receipt address. */
export function useReceiptMailboxes(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  const key = keys.receiptMailboxes(householdId);
  const { apply } = useUnsaved(unsavedMailboxes, key);
  const mailboxes = useQuery({
    queryKey: key,
    queryFn: () => data.receiptMailboxes(householdId),
    select: apply,
  });
  // Both answer with the caller's mailboxes as they are now.
  const update = (next: string[]) => queryClient.setQueryData(key, next);
  const add = useMutation({
    mutationFn: (address: string) => data.addReceiptMailbox(householdId, address),
    onSuccess: update,
  });
  const remove = (address: string) =>
    unsavedMailboxes.add(
      queryClient,
      key,
      (shown) => shown.filter((other) => other !== address),
      async () => {
        update(await data.removeReceiptMailbox(householdId, address));
        void queryClient.resetQueries({ queryKey: keys.forwardingRequests(householdId) });
      },
    );
  return { mailboxes: mailboxes.data ?? [], add, remove };
}

export function useCreateInvite(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => data.createInvite(householdId),
    onSuccess: () => {
      queryClient.setQueryData<Household>(
        keys.household(householdId),
        (old) => old && { ...old, needsInvite: false },
      );
    },
  });
}

/**
 * Household settings that change rarely and need the server: names, members, locations.
 * Each call answers with the whole household, which replaces the cached copy.
 */
export function useHouseholdAdmin(householdId: string) {
  const data = useData();
  const queryClient = useQueryClient();
  const meId = useMe().data?.id ?? "";
  const store = useCallback(
    async (detail: ApiHousehold) => {
      // A refresh that began before this change still holds the household as it was. Stop it, or
      // it ends later and puts the old copy back.
      await queryClient.cancelQueries({ queryKey: keys.household(householdId) });
      queryClient.setQueryData<Household>(keys.household(householdId), (old) => {
        const next = toHousehold(detail, undefined, meId);
        return old
          ? {
              ...next,
              thisMonth: old.thisMonth,
              lastMonth: old.lastMonth,
              rescuedThisWeek: old.rescuedThisWeek,
              weekStreak: old.weekStreak,
              weekKept: old.weekKept,
              totalAdded: old.totalAdded,
              impactThisMonth: old.impactThisMonth,
              impactLastMonth: old.impactLastMonth,
            }
          : next;
      });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      void queryClient.invalidateQueries({ queryKey: keys.foods(householdId) });
    },
    [queryClient, householdId, meId],
  );
  return useMemo(() => {
    const defer = (change: (shown: Household) => Household, request: () => Promise<unknown>) =>
      unsavedHouseholds.add(queryClient, keys.household(householdId), change, request);
    return {
      autoAdd: (enabled: boolean) => data.autoAdd(householdId, enabled).then(store),
      rename: (name: string) => data.renameHousehold(householdId, name).then(store),
      setRole: (userId: string, role: Role) =>
        data.setMemberRole(householdId, userId, role).then(store),
      removeMember: (userId: string) =>
        defer(
          (shown) => ({ ...shown, members: shown.members.filter(({ id }) => id !== userId) }),
          async () => {
            await data.removeMember(householdId, userId);
            void queryClient.resetQueries({ queryKey: keys.forwardingRequests(householdId) });
          },
        ),
      addLocation: (name: string, kind: LocationKind) =>
        data.addLocation(householdId, name, kind).then(store),
      renameLocation: (locationId: string, name: string) =>
        data.renameLocation(householdId, locationId, name).then(store),
      orderLocations: (locationIds: string[]) =>
        defer(
          (shown) => ({
            ...shown,
            locations: locationIds.flatMap((id) => shown.locations.filter((l) => l.id === id)),
          }),
          () => data.orderLocations(householdId, locationIds).then(store),
        ),
      deleteLocation: (locationId: string) =>
        defer(
          (shown) => ({ ...shown, locations: shown.locations.filter((l) => l.id !== locationId) }),
          () => data.deleteLocation(householdId, locationId).then(store),
        ),
    };
  }, [data, queryClient, householdId, store]);
}

/** Your households: create one, choose the main one, leave one. */
export function useMyHouseholds() {
  const { data, sync } = useSpeis();
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      create: async (name: string, icon?: HomeIcon) => {
        const detail = await data.createHousehold(name, icon);
        await queryClient.invalidateQueries({ queryKey: keys.me });
        return detail.id;
      },
      setMain: async (householdId: string) => {
        const me = await data.setMainHousehold(householdId);
        queryClient.setQueryData(keys.me, toMe(me));
      },
      /** Takes the household off your list at once. `save` leaves it, `undo` stays in it. */
      leave: (householdId: string, userId: string) =>
        unsavedMe.add(
          queryClient,
          keys.me,
          (me) => me && { ...me, households: me.households.filter((h) => h.id !== householdId) },
          async () => {
            await data.removeMember(householdId, userId);
            sync.forget(householdId);
          },
        ),
    }),
    [data, queryClient, sync],
  );
}

/** Saves changes to your account, such as the reminder time, and keeps the cached account in step. */
export function useUpdateMe() {
  const data = useData();
  const queryClient = useQueryClient();
  return useCallback(
    async (changes: Parameters<SpeisData["updateMe"]>[0]) => {
      const me = toMe(await data.updateMe(changes));
      queryClient.setQueryData<Me | null>(keys.me, (current) => {
        if (!current || current.id !== me.id) return current;
        // Onboarding also creates, renames or joins a household before this request.
        if (changes.onboarded != null || changes.main_household_id != null) return me;
        return {
          ...current,
          digestTimes: changes.digest_times == null ? current.digestTimes : me.digestTimes,
          language: changes.locale == null ? current.language : me.language,
          closedPrompts: me.closedPrompts,
          pushDevices: me.pushDevices,
          remindersPausedUntil: me.remindersPausedUntil,
        };
      });
      if (changes.starter_household_name) {
        await queryClient.invalidateQueries({ queryKey: keys.household(me.mainHouseholdId) });
      }
      // Reminder times, a pause, a closed offer or another main household change what the
      // check offers.
      void queryClient.invalidateQueries({ queryKey: ["firstCheck"] });
      return me;
    },
    [data, queryClient],
  );
}

export function useSetLanguage() {
  const data = useData();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (language: Language) => data.setLanguage(language),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.me }),
  });
}

/**
 * Deletes the account and `leave`s its pages for the login page. Leaving starts in the same step
 * that forgets the account: the confirm dialog unmounts right after, and would otherwise step
 * back in the history to the deleted account's page.
 */
export function useDeleteAccount(leave: () => Promise<void>) {
  const { data, close } = useSpeis();
  const queryClient = useQueryClient();
  return useCallback(async () => {
    try {
      await data.deleteAccount();
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: keys.me });
      throw error;
    }
    shutdownAnalytics();
    await releasePreviousDevice(null).catch(() => undefined);
    await applyAppBadge(navigator, 0);
    await Promise.all([close(), leave()]);
  }, [data, close, leave, queryClient]);
}
