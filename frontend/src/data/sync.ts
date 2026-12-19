import type { QueryClient } from "@tanstack/react-query";
import { del, get, set } from "idb-keyval";
import type { HouseholdRef, Me } from "../ui/model";
import { ApiError } from "./api";
import { learnedDateKind } from "./apply";
import { type DeleteFoodCommand, undoCommand } from "./commands";
import type { Snapshot } from "./optimistic";
import type { ApiStock, Command, CommandResult, SpeisData } from "./speis";

/** `sent`: the server has it, but no stock fetched since shows it. It stays to keep showing. */
export type OutboxEntry = { householdId: string; command: Command; sent?: boolean };

const STORAGE_KEY = "speis.outbox";
const MAX_BATCH = 500;
const RETRY_MS = 30_000;

export const keys = {
  me: ["me"] as const,
  household: (h: string) => ["household", h] as const,
  stock: (h: string) => ["stock", h] as const,
  foods: (h: string) => ["foods", h] as const,
  barcodes: (h: string) => ["barcodes", h] as const,
  receiptLinks: (h: string) => ["receiptLinks", h] as const,
  recipes: (h: string) => ["recipes", h] as const,
  history: (h: string, foodId: string) => ["history", h, foodId, "events"] as const,
  waste: (h: string, month: string) => ["waste", h, month] as const,
  impact: (h: string, range: "month" | "3m" | "year") => ["impact", h, range] as const,
  receiptAddress: (h: string) => ["receiptAddress", h] as const,
  waitingReceipts: (h: string) => ["waitingReceipts", h] as const,
  forwardingRequests: (h: string) => ["forwardingRequests", h] as const,
  receiptMailboxes: (h: string) => ["receiptMailboxes", h] as const,
  mcpTokens: (h: string) => ["mcpTokens", h] as const,
};

type SingleTimeProfile = Omit<Me, "digestTimes" | "households"> & {
  digestTime: string;
  households: Omit<HouseholdRef, "notifyExpiry">[];
};

/** Keep the offline profile usable across the schedule upgrade. Revalidate on mount
 * because a reload can beat the last throttled write to IndexedDB. */
export function restoreCachedMe(client: QueryClient) {
  const cached = client.getQueryData<Me | SingleTimeProfile | null>(keys.me);
  if (cached && "digestTime" in cached) {
    const { digestTime, ...me } = cached;
    client.setQueryData<Me>(keys.me, {
      ...me,
      digestTimes: [digestTime],
      households: me.households.map((h) => ({ ...h, notifyExpiry: h.isMain })),
    });
  }
  void client.invalidateQueries({ queryKey: keys.me });
}

/** A batch the server will never take: drop it instead of retrying forever. */
function isPermanent(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 401 &&
    error.status !== 403 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

/** The commands that change what a barcode or receipt line is linked to. */
const LINK_COMMANDS = new Set<Command["type"]>([
  "link_barcode",
  "link_receipt_text",
  "forget_link",
  "delete_food",
  "set_food",
  "undo",
]);

/** Commands that always require a fresh food catalog. */
const FOOD_COMMANDS = new Set<Command["type"]>([
  "forget_shelf_life",
  "set_shelf_life",
  "create_category",
  "create_food",
  "rename_food",
  "delete_food",
  "set_pack_size",
  "set_min_quantity",
]);

/**
 * Commands wait in an IndexedDB outbox until a stock fetched from the server contains them. That
 * stock replaces the cached stock in the same step that removes them from the outbox, so the
 * optimistic state never shows a command twice or not at all. A batch the server took whose
 * stock fetch failed stays in the outbox, marked `sent`, until a later fetch succeeds.
 */

export function createSync(data: SpeisData, queryClient: QueryClient) {
  let entries: readonly OutboxEntry[] = [];
  const inFlight = new Set<OutboxEntry>();
  const snapshots = new Map<string, Snapshot>();
  const resultsListeners = new Set<(result: CommandResult) => void>();
  const listeners = new Set<() => void>();
  const flushing = new Map<string, Promise<void>>();
  const revisions = new Map<string, number>();
  let session = 0;

  const change = (next: readonly OutboxEntry[]) => {
    entries = next;
    void set(STORAGE_KEY, entries).catch(() => undefined);
    for (const listener of listeners) listener();
  };

  /**
   * Fetches the stock and, in the same step, drops the commands in `batch` from the outbox.
   * When one of them changed a food, the foods come along too, so a new name or minimum never
   * shows the server's old value in between.
   */
  async function refresh(
    householdId: string,
    batch: readonly OutboxEntry[],
    account: number,
  ): Promise<ApiStock> {
    const revision = revisions.get(householdId);
    const contained = new Set(batch);
    const changesFoods = batch.some(({ command }) => {
      if (learnedDateKind(command)) return true;
      if (command.type === "check_stock") return !!command.minimum;
      if (command.type === "undo") {
        const before = snapshots.get(command.event_id);
        return !before || !!before.minimum;
      }
      return FOOD_COMMANDS.has(command.type);
    });
    const [stock, foods] = await Promise.all([
      data.stock(householdId),
      changesFoods ? data.foods(householdId) : undefined,
    ]);
    if (account !== session) throw new Error("Session ended");
    // A write started after this background read. Its refresh takes priority.
    if (revision !== revisions.get(householdId)) return readStock(householdId);
    queryClient.setQueryData(keys.stock(householdId), stock);
    if (foods) queryClient.setQueryData(keys.foods(householdId), foods);
    if (contained.size === 0) return stock;
    change(entries.filter((entry) => !contained.has(entry)));
    // The shopping list lives in the stock just set, so a list change refetches nothing else.
    if (batch.every((e) => e.command.type.startsWith("shopping_"))) return stock;
    const removed = batch.some((e) => e.command.type === "delete_food");
    const recipes = removed || batch.some((e) => e.command.type.endsWith("_recipe"));
    const links = batch.some((e) => LINK_COMMANDS.has(e.command.type));
    for (const key of [
      keys.household(householdId),
      ...(foods ? [] : [keys.foods(householdId)]),
      ...(links ? [keys.barcodes(householdId), keys.receiptLinks(householdId)] : []),
      ["history", householdId],
      ["impact", householdId],
      ["waste", householdId],
      ...(recipes ? [keys.recipes(householdId)] : []),
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    return stock;
  }

  async function readStock(householdId: string): Promise<ApiStock> {
    const account = session;
    while (flushing.has(householdId)) await flushing.get(householdId);
    if (account !== session) throw new Error("Session ended");
    const sent = entries.filter((e) => e.sent && e.householdId === householdId);
    return refresh(householdId, sent, account);
  }

  // A malformed command from an older client can invalidate the whole request.
  // Retry smaller batches in order so categories still precede their foods.
  async function submit(householdId: string, commands: Command[], account: number): Promise<void> {
    if (account !== session) return;
    try {
      const results = await data.send(householdId, commands);
      if (account !== session) return;
      for (const result of results) {
        for (const listener of resultsListeners) listener(result);
        if (result.status === "rejected") {
          console.warn(`Speis: command ${result.id} rejected: ${result.reason}`);
        }
      }
    } catch (error) {
      if (!(error instanceof ApiError && [400, 413, 422].includes(error.status))) throw error;
      if (commands.length === 1) {
        console.error("Speis: invalid command", commands[0]?.id, error);
        return;
      }
      const middle = Math.floor(commands.length / 2);
      await submit(householdId, commands.slice(0, middle), account);
      await submit(householdId, commands.slice(middle), account);
    }
  }

  async function send(householdId: string, batch: readonly OutboxEntry[]): Promise<boolean> {
    const account = session;
    revisions.set(householdId, (revisions.get(householdId) ?? 0) + 1);
    const unsent = batch.filter((entry) => !entry.sent);
    for (const entry of batch) inFlight.add(entry);
    try {
      if (unsent.length > 0)
        await submit(
          householdId,
          unsent.map((entry) => entry.command),
          account,
        );
      if (account !== session) return false;
      const fresh = await refresh(householdId, batch, account).catch(() => undefined);
      if (account !== session) return false;
      if (!fresh) {
        const done = new Set(batch);
        change(entries.map((entry) => (done.has(entry) ? { ...entry, sent: true } : entry)));
        return false;
      }
      return true;
    } catch (error) {
      if (account !== session || !isPermanent(error)) return false;
      console.error("Speis: dropping commands the server refused", error);
      const dropped = new Set(unsent);
      change(entries.filter((entry) => !dropped.has(entry)));
      void queryClient.invalidateQueries({ queryKey: keys.stock(householdId) });
      return true;
    } finally {
      for (const entry of batch) inFlight.delete(entry);
    }
  }

  // One ordered queue per household. A failed refresh in one must not block another.
  async function drain(householdId: string) {
    while (true) {
      const batch = entries.filter((e) => e.householdId === householdId).slice(0, MAX_BATCH);
      if (!batch.length || !(await send(householdId, batch))) return;
    }
  }

  async function settled() {
    while (flushing.size) await Promise.all(flushing.values());
  }

  function flush() {
    for (const id of new Set(entries.map((entry) => entry.householdId))) {
      if (!flushing.has(id)) {
        const account = session;
        const task = drain(id).finally(() => {
          if (account === session) flushing.delete(id);
        });
        flushing.set(id, task);
      }
    }
    return settled();
  }

  return {
    async load() {
      const saved = await get<OutboxEntry[]>(STORAGE_KEY).catch(() => undefined);
      if (saved?.length) change([...saved, ...entries]);
    },

    /** Starts flushing on reconnect, when the app comes back to the front, and every 30 s. */
    start(): () => void {
      const kick = () => {
        if (entries.length > 0) void flush();
      };
      const visible = () => document.visibilityState === "visible" && kick();
      window.addEventListener("online", kick);
      document.addEventListener("visibilitychange", visible);
      const timer = setInterval(kick, RETRY_MS);
      kick();
      return () => {
        window.removeEventListener("online", kick);
        document.removeEventListener("visibilitychange", visible);
        clearInterval(timer);
      };
    },

    onResult(listener: (result: CommandResult) => void) {
      resultsListeners.add(listener);
      return () => {
        resultsListeners.delete(listener);
      };
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    entries: () => entries,
    snapshots: snapshots as ReadonlyMap<string, Snapshot>,

    enqueue(householdId: string, items: readonly { command: Command; before?: Snapshot }[]) {
      for (const { command, before } of items) if (before) snapshots.set(command.id, before);
      change([...entries, ...items.map(({ command }) => ({ householdId, command }))]);
      void flush();
    },

    /** A command the server has not seen yet is simply dropped. Otherwise the server undoes it. */
    undo(householdId: string, commandId: string) {
      const entry = entries.find(
        (e) => e.householdId === householdId && e.command.id === commandId,
      );
      if (entry && !entry.sent && !inFlight.has(entry)) {
        snapshots.delete(commandId);
        change(entries.filter((e) => e !== entry));
        return;
      }
      this.enqueue(householdId, [{ command: undoCommand(commandId) }]);
    },

    flush,

    async deleteFood(householdId: string, command: DeleteFoodCommand | "refresh") {
      const account = session;
      if (command !== "refresh") {
        await flush();
        if (account !== session) throw new Error("Session ended");
        if (entries.some((entry) => entry.householdId === householdId)) {
          throw new Error("Pending household changes");
        }
        const [result] = await data.send(householdId, [command]);
        if (account !== session) throw new Error("Session ended");
        if (!result) throw new Error("Missing command result");
        if (result.status === "rejected") {
          if (result.reason === "food_not_found" || result.reason === "invalid_entry") {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: keys.foods(householdId) }),
              queryClient.invalidateQueries({ queryKey: keys.stock(householdId) }),
            ]);
          }
          return result.reason ?? "invalid_entry";
        }
        change([...entries, { householdId, command, sent: true }]);
      }
      await flush();
      return entries.some(
        (entry) => entry.householdId === householdId && entry.command.type === "delete_food",
      )
        ? "refresh"
        : null;
    },

    settled,
    stock: readStock,

    async clear() {
      session++;
      flushing.clear();
      revisions.clear();
      change([]);
      snapshots.clear();
      await del(STORAGE_KEY).catch(() => undefined);
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
