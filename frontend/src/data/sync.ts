import type { QueryClient } from "@tanstack/react-query";
import { del, get, set } from "idb-keyval";
import { ApiError } from "./api";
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
  history: (h: string, foodId: string) => ["history", h, foodId] as const,
  waste: (h: string, month: string) => ["waste", h, month] as const,
  impact: (h: string, range: "month" | "3m" | "year") => ["impact", h, range] as const,
  receiptAddress: (h: string) => ["receiptAddress", h] as const,
  waitingReceipts: (h: string) => ["waitingReceipts", h] as const,
  forwardingRequests: (h: string) => ["forwardingRequests", h] as const,
  receiptMailboxes: (h: string) => ["receiptMailboxes", h] as const,
};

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
  const inFlight = new Set<string>();
  const snapshots = new Map<string, Snapshot>();
  const resultsListeners = new Set<(result: CommandResult) => void>();
  const listeners = new Set<() => void>();
  let flushing: Promise<void> | null = null;
  let again = false;

  const change = (next: readonly OutboxEntry[]) => {
    entries = next;
    void set(STORAGE_KEY, entries).catch(() => undefined);
    for (const listener of listeners) listener();
  };

  /**
   * Fetches the stock and, in the same step, drops the commands in `contained` from the outbox.
   * When one of them changed a food, the foods come along too, so a new name or minimum never
   * shows the server's old value in between.
   */
  async function refresh(householdId: string, contained: ReadonlySet<string>): Promise<ApiStock> {
    const changesFoods = entries.some(({ command }) => {
      if (!contained.has(command.id)) return false;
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
    queryClient.setQueryData(keys.stock(householdId), stock);
    if (foods) queryClient.setQueryData(keys.foods(householdId), foods);
    if (contained.size === 0) return stock;
    const done = entries.filter((e) => contained.has(e.command.id));
    change(entries.filter((entry) => !contained.has(entry.command.id)));
    // The shopping list lives in the stock just set, so a list change refetches nothing else.
    if (done.length > 0 && done.every((e) => e.command.type.startsWith("shopping_"))) return stock;
    const removed = done.some((e) => e.command.type === "delete_food");
    const recipes = removed || done.some((e) => e.command.type.endsWith("_recipe"));
    const links = done.some((e) => LINK_COMMANDS.has(e.command.type));
    for (const key of [
      keys.household(householdId),
      ...(foods ? [] : [keys.foods(householdId)]),
      ...(links ? [keys.barcodes(householdId), keys.receiptLinks(householdId)] : []),
      ["history", householdId],
      ["impact", householdId],
      ...(removed ? [["waste", householdId]] : []),
      ...(recipes ? [keys.recipes(householdId)] : []),
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    return stock;
  }

  const sentIds = (householdId: string) =>
    entries.filter((e) => e.sent && e.householdId === householdId).map((e) => e.command.id);

  // A malformed command from an older client can invalidate the whole request.
  // Retry smaller batches in order so categories still precede their foods.
  async function submit(householdId: string, commands: Command[]): Promise<void> {
    try {
      const results = await data.send(householdId, commands);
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
      await submit(householdId, commands.slice(0, middle));
      await submit(householdId, commands.slice(middle));
    }
  }

  async function send(householdId: string, batch: readonly OutboxEntry[]): Promise<boolean> {
    const unsent = batch.filter((entry) => !entry.sent);
    for (const entry of batch) inFlight.add(entry.command.id);
    try {
      if (unsent.length > 0)
        await submit(
          householdId,
          unsent.map((entry) => entry.command),
        );
      const done = new Set(batch.map((entry) => entry.command.id));
      const fresh = await refresh(householdId, done).catch(() => undefined);
      if (!fresh) {
        change(
          entries.map((entry) => (done.has(entry.command.id) ? { ...entry, sent: true } : entry)),
        );
        return false;
      }
      return true;
    } catch (error) {
      if (!isPermanent(error)) return false;
      console.error("Speis: dropping commands the server refused", error);
      const dropped = new Set(unsent.map((entry) => entry.command.id));
      change(entries.filter((entry) => !dropped.has(entry.command.id)));
      void queryClient.invalidateQueries({ queryKey: keys.stock(householdId) });
      return true;
    } finally {
      for (const entry of batch) inFlight.delete(entry.command.id);
    }
  }

  async function run() {
    do {
      again = false;
      const waiting = entries.filter((entry) => !inFlight.has(entry.command.id));
      const households = [...new Set(waiting.map((entry) => entry.householdId))];
      for (const householdId of households) {
        const batch = waiting
          .filter((entry) => entry.householdId === householdId)
          .slice(0, MAX_BATCH);
        if (!(await send(householdId, batch))) return;
        if (batch.length === MAX_BATCH) again = true;
      }
    } while (again);
  }

  function flush(): Promise<void> {
    if (flushing) {
      again = true;
      return flushing;
    }
    flushing = run().finally(() => {
      flushing = null;
    });
    return flushing;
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
      const entry = entries.find((e) => e.command.id === commandId);
      if (entry && !entry.sent && !inFlight.has(commandId)) {
        change(entries.filter((entry) => entry.command.id !== commandId));
        return;
      }
      this.enqueue(householdId, [{ command: undoCommand(commandId) }]);
    },

    flush,

    async deleteFood(householdId: string, command: DeleteFoodCommand | "refresh") {
      if (command !== "refresh") {
        await flush();
        if (entries.some((entry) => entry.householdId === householdId)) {
          throw new Error("Pending household changes");
        }
        const [result] = await data.send(householdId, [command]);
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

    /** Resolves once no batch is on its way, so a fetch cannot race a batch. */
    async settled(): Promise<void> {
      while (flushing) await flushing;
    },

    /** The server's stock, fetched once no batch is on its way. */
    async stock(householdId: string): Promise<ApiStock> {
      await this.settled();
      return refresh(householdId, new Set(sentIds(householdId)));
    },

    async clear() {
      change([]);
      snapshots.clear();
      await del(STORAGE_KEY).catch(() => undefined);
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
