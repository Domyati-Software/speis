import type { QueryClient } from "@tanstack/react-query";
import type { HouseholdRef, Me } from "../ui/model";
import { ApiError } from "./api";
import { learnedDateKind } from "./apply";
import { type DeleteFoodCommand, undoCommand } from "./commands";
import { toMe } from "./map";
import type { Snapshot } from "./optimistic";
import { createOutbox, type OutboxEntry } from "./outbox";
import { receive } from "./receive";
import type { ApiMe, ApiStock, Command, CommandResult, SpeisData } from "./speis";

export type { OutboxEntry } from "./outbox";
export type SyncData = Pick<
  SpeisData,
  "stock" | "foods" | "recipes" | "barcodes" | "receiptLinks" | "send" | "me"
>;

/** What became of commands: the server's result for one, or that this phone did not take them, or
 * did not undo one, as the server was already ending the session. */
export type CommandEnd =
  | CommandResult
  | { status: "too_late"; ids: readonly string[] }
  | { status: "not_undone"; id: string };

const MAX_BATCH = 500;
const RETRY_MS = 30_000;

/** Everything a query keeps of one household. All of it goes when the person is out of it. */
const householdKeys = {
  household: (h: string) => ["household", h] as const,
  stock: (h: string) => ["stock", h] as const,
  foods: (h: string) => ["foods", h] as const,
  barcodes: (h: string) => ["barcodes", h] as const,
  receiptLinks: (h: string) => ["receiptLinks", h] as const,
  recipes: (h: string) => ["recipes", h] as const,
  history: (h: string, foodId: string) => ["history", h, foodId, "events"] as const,
  waste: (h: string, month: string) => ["waste", h, month] as const,
  impact: (h: string, range: "month" | "3m" | "year", month?: string) =>
    // Phones keep reports of the running month under the short key.
    month ? (["impact", h, range, month] as const) : (["impact", h, range] as const),
  receiptShortcut: (h: string) => ["receiptShortcut", h] as const,
  imports: (h: string) => ["imports", h] as const,
  receiptAddress: (h: string) => ["receiptAddress", h] as const,
  waitingReceipts: (h: string) => ["waitingReceipts", h] as const,
  receiptPhoto: (h: string, receiptId: string, photoId: string) =>
    ["receiptPhoto", h, receiptId, photoId] as const,
  mailFailures: (h: string) => ["mailFailures", h] as const,
  forwardingRequests: (h: string) => ["forwardingRequests", h] as const,
  receiptMailboxes: (h: string) => ["receiptMailboxes", h] as const,
  mcpConnections: (h: string) => ["mcpConnections", h] as const,
  firstCheck: (h: string) => ["firstCheck", h] as const,
  firstCheckLanding: (h: string, nudge?: string) => ["firstCheckLanding", h, nudge] as const,
  importReview: (h: string, id: string) => ["importReview", h, id] as const,
};

export const keys = { me: ["me"] as const, ...householdKeys };

export function householdOf(key: readonly unknown[]) {
  return typeof key[0] === "string" &&
    Object.hasOwn(householdKeys, key[0]) &&
    typeof key[1] === "string"
    ? key[1]
    : undefined;
}

/** A profile saved by an earlier version, before some of its fields existed. */
type CachedHousehold = Omit<
  HouseholdRef,
  | "notifyExpiry"
  | "expiryWarningDays"
  | "notifyCheck"
  | "checkEveryDays"
  | "combineCheckWithExpiry"
  | "notifyFreezer"
  | "freezerAfterMonths"
  | "freezerEveryDays"
> &
  Partial<
    Pick<
      HouseholdRef,
      | "notifyExpiry"
      | "expiryWarningDays"
      | "notifyCheck"
      | "checkEveryDays"
      | "combineCheckWithExpiry"
      | "notifyFreezer"
      | "freezerAfterMonths"
      | "freezerEveryDays"
    >
  >;
type CachedMe = Omit<
  Me,
  "digestTimes" | "pushDevices" | "closedPrompts" | "remindersPausedUntil" | "households"
> &
  Partial<Pick<Me, "digestTimes" | "pushDevices" | "closedPrompts" | "remindersPausedUntil">> & {
    /** The one reminder time, before there could be several. */
    digestTime?: string;
    households: CachedHousehold[];
  };

function upgradeProfile({ digestTime, ...saved }: CachedMe): Me {
  return {
    digestTimes: digestTime === undefined ? [] : [digestTime],
    // An old profile cannot tell whether the account gets reminders, so Home offers none until
    // the server answers.
    pushDevices: 0,
    closedPrompts: ["reminder_card"],
    remindersPausedUntil: null,
    ...saved,
    households: saved.households.map((h) => {
      const notifyExpiry = h.notifyExpiry ?? h.isMain;
      return {
        ...h,
        notifyExpiry,
        expiryWarningDays: h.expiryWarningDays ?? [2, 0, -1],
        notifyCheck: h.notifyCheck ?? notifyExpiry,
        checkEveryDays: h.checkEveryDays ?? 7,
        combineCheckWithExpiry: h.combineCheckWithExpiry ?? true,
        notifyFreezer: h.notifyFreezer ?? true,
        freezerAfterMonths: h.freezerAfterMonths ?? 3,
        freezerEveryDays: h.freezerEveryDays ?? 30,
      };
    }),
  };
}

/** Keep the offline profile usable across upgrades. Revalidate on mount because a reload can
 * beat the last throttled write to IndexedDB. */
export function restoreCachedMe(client: QueryClient) {
  const cached = client.getQueryData<CachedMe | null>(keys.me);
  if (cached) client.setQueryData<Me>(keys.me, upgradeProfile(cached));
  void client.invalidateQueries({ queryKey: keys.me });
}

/**
 * Shows and saves a profile the server returned for a change. `change` takes over only what was
 * changed, as other settings may be saving at the same moment. Once a household is missing from the
 * profile, all of it counts: the person may no longer see that household.
 */
export function receiveProfile(client: QueryClient, me: Me, change: (current: Me) => Me) {
  const listed = new Set(me.households.map((h) => h.id));
  receive<Me | null>(client, keys.me, (current) => {
    if (current?.id !== me.id) return current;
    return current.households.every((h) => listed.has(h.id)) ? change(current) : me;
  });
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
  "set_variant",
  "undo",
]);

/** Commands that always require a fresh food catalog. */
const FOOD_COMMANDS = new Set<Command["type"]>([
  "forget_shelf_life",
  "set_shelf_life",
  "create_category",
  "create_food",
  "rename_food",
  "set_food_icon",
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

export function createSync(
  data: SyncData,
  queryClient: QueryClient,
  userId: string | null,
  confirmed = true,
) {
  const revoked = new Set<string>();
  let entries: readonly OutboxEntry[] = [];
  const inFlight = new Set<OutboxEntry>();
  const snapshots = new Map<string, Snapshot>();
  /** The commands the server took since the app opened, and the undos sent for each command. */
  const accepted = new Set<string>();
  const undos = new Map<string, string[]>();
  const resultsListeners = new Set<(end: CommandEnd) => void>();
  const listeners = new Set<() => void>();
  const flushing = new Map<string, Promise<void>>();
  const revisions = new Map<string, number>();
  let session = 0;
  let leaving = false;
  const cancelling = new Map<OutboxEntry, { promise: Promise<boolean>; settle: () => void }>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const outbox = createOutbox(userId, notify);

  function change(next: readonly OutboxEntry[]) {
    entries = next;
    notify();
  }

  function tell(end: CommandEnd) {
    for (const listener of resultsListeners) listener(end);
  }

  /** Whoever sent them may only now say that it is done, and this has to follow that. */
  function turnDown(end: CommandEnd) {
    queueMicrotask(() => tell(end));
  }

  /** The server refused the request, so there is no result that says why. */
  function refused(commands: readonly Command[]) {
    for (const { id } of commands) tell({ id, status: "rejected", reason: null });
  }

  const holds = (id: string) => accepted.has(id) || entries.some((e) => e.command.id === id);

  function noteUndo(commandId: string, undoId: string) {
    undos.set(commandId, [...(undos.get(commandId) ?? []), undoId]);
  }

  function forget(householdId: string) {
    if (revoked.has(householdId)) return;
    revoked.add(householdId);
    for (const e of entries) if (e.householdId === householdId) snapshots.delete(e.command.id);
    outbox.forget(householdId);
    change(entries.filter((e) => e.householdId !== householdId));
    queryClient.removeQueries({ predicate: (q) => householdOf(q.queryKey) === householdId });
  }

  function applyAccount(me: ApiMe) {
    if (me.id !== userId) return;
    confirmed = true;
    const ids = new Set(me.households.map((h) => h.id));
    const known = new Set(entries.map((e) => e.householdId));
    for (const { queryKey } of queryClient.getQueryCache().getAll()) {
      const id = householdOf(queryKey);
      if (id) known.add(id);
    }
    for (const id of ids) revoked.delete(id);
    for (const id of known) if (!ids.has(id)) forget(id);
    receive(queryClient, keys.me, toMe(me));
  }

  async function readAccount(account: number): Promise<ApiMe | null> {
    const changes = () => queryClient.getQueryState(keys.me)?.dataUpdateCount;
    const before = changes();
    const current = await data.me();
    if (account !== session || !current || current.id !== userId) return null;
    // A setting was saved during this read. The answer may be older and would take it back.
    if (changes() !== before) return readAccount(account);
    applyAccount(current);
    return current;
  }

  // Session queries, offline startup and recovery after a 404 share one request.
  let checking: Promise<ApiMe | null> | undefined;
  function me() {
    const account = session;
    checking ??= readAccount(account).finally(() => {
      if (account === session) checking = undefined;
    });
    return checking;
  }

  /**
   * Fetches the stock and, in the same step, drops the commands in `batch` from the outbox.
   * Refresh changed foods, recipes and links before dropping their optimistic versions. Otherwise
   * opening a just-saved recipe can initialize its editor with an empty draft, and a line that
   * was just linked leaves "What Speis remembers" for a moment, which closes its open sheet.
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
    const changesRecipes = batch.some(
      ({ command }) => command.type === "save_recipe" || command.type === "delete_recipe",
    );
    // Only a list of links that was loaded can show a link, so only that one is read again.
    const linkLists = (
      batch.some((e) => LINK_COMMANDS.has(e.command.type))
        ? ([
            [keys.barcodes(householdId), () => data.barcodes(householdId)],
            [keys.receiptLinks(householdId), () => data.receiptLinks(householdId)],
          ] as const)
        : []
    ).filter(([key]) => queryClient.getQueryState(key));
    // A read of such a list that began before the server had this batch would end later and put
    // the list back as it was. A read that begins from here on has the batch in it.
    await Promise.all(linkLists.map(([queryKey]) => queryClient.cancelQueries({ queryKey })));
    const [stock, foods, recipes, links] = await Promise.all([
      data.stock(householdId),
      changesFoods ? data.foods(householdId) : undefined,
      changesRecipes ? data.recipes(householdId) : undefined,
      Promise.all(linkLists.map(async ([key, read]) => [key, await read()] as const)),
    ]);
    if (account !== session || revoked.has(householdId)) throw new Error("Session ended");
    // A write started after this background read. Its refresh takes priority.
    if (revision !== revisions.get(householdId)) return readStock(householdId);
    receive(queryClient, keys.stock(householdId), stock);
    if (foods) receive(queryClient, keys.foods(householdId), foods);
    if (recipes) receive(queryClient, keys.recipes(householdId), recipes);
    for (const [key, list] of links) receive(queryClient, key, list);
    if (contained.size === 0) return stock;
    // A receipt taken in this batch is gone from the server, applied or rejected: drop it from
    // the waiting list before its take leaves the outbox, which hides it until now.
    const taken = new Set(
      batch.flatMap(({ command }) => (command.type === "take_receipt" ? [command.receipt_id] : [])),
    );
    // An undo may put a taken receipt back.
    if (taken.size > 0 || batch.some(({ command }) => command.type === "undo")) {
      const waiting = keys.waitingReceipts(householdId);
      queryClient.setQueryData<{ id: string }[]>(waiting, (list) =>
        list?.filter((receipt) => !taken.has(receipt.id)),
      );
      void queryClient.invalidateQueries({ queryKey: waiting });
    }
    outbox.finish(batch, "remove");
    change(entries.filter((entry) => !contained.has(entry)));
    // The shopping list lives in the stock just set, so a list change refetches nothing else.
    if (batch.every((e) => e.command.type.startsWith("shopping_"))) return stock;
    const removed = batch.some((e) => e.command.type === "delete_food");
    for (const key of [
      keys.household(householdId),
      // What the check offers depends on the food at home.
      keys.firstCheck(householdId),
      ...(foods ? [] : [keys.foods(householdId)]),
      ["history", householdId],
      ["impact", householdId],
      ["waste", householdId],
      ...(removed && !recipes ? [keys.recipes(householdId)] : []),
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    return stock;
  }

  async function readStock(householdId: string): Promise<ApiStock> {
    const account = session;
    while (flushing.has(householdId)) await flushing.get(householdId);
    if (account !== session || revoked.has(householdId)) throw new Error("Session ended");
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
        tell(result);
        if (result.status === "rejected") {
          console.warn(`Speis: command ${result.id} rejected: ${result.reason}`);
        } else {
          accepted.add(result.id);
        }
      }
    } catch (error) {
      if (!(error instanceof ApiError && [400, 413, 422].includes(error.status))) throw error;
      if (commands.length === 1) {
        console.error("Speis: invalid command", commands[0]?.id, error);
        if (account === session) refused(commands);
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
    for (const entry of batch) inFlight.add(entry);
    const claim = await outbox.claim(batch);
    try {
      if (!claim || account !== session || revoked.has(householdId)) return false;
      // Another tab sent the rest or took it back, and only that tab knows which.
      const own = new Set(claim.entries);
      for (const entry of batch) if (!entry.sent && !own.has(entry)) accepted.add(entry.command.id);
      if (claim.entries.length)
        await submit(
          householdId,
          claim.entries.map((e) => e.command),
          account,
        );
      if (account !== session || revoked.has(householdId)) return false;
      try {
        await refresh(householdId, batch, account);
      } catch (error) {
        if (account !== session || revoked.has(householdId)) return false;
        if (error instanceof ApiError && error.status === 404) {
          await me().catch(() => null);
          if (account !== session || revoked.has(householdId)) return false;
        }
        outbox.finish(batch, "sent");
        const done = new Set(batch);
        change(entries.map((entry) => (done.has(entry) ? { ...entry, sent: true } : entry)));
        return false;
      }
      return true;
    } catch (error) {
      if (!claim || account !== session || revoked.has(householdId)) return false;
      if (error instanceof ApiError && error.status === 404) {
        await me().catch(() => null);
        if (account !== session || revoked.has(householdId)) return false;
      }
      if (!isPermanent(error) || (error instanceof ApiError && error.status === 404)) {
        if (claim.until) outbox.finish(claim.entries, "release", claim.until);
        return false;
      }
      console.error("Speis: dropping commands the server refused", error);
      const dropped = new Set(claim.entries);
      outbox.finish(claim.entries, "remove");
      change(entries.filter((entry) => !dropped.has(entry)));
      refused(claim.entries.map((entry) => entry.command));
      void queryClient.invalidateQueries({ queryKey: keys.stock(householdId) });
      return true;
    } finally {
      for (const entry of batch) inFlight.delete(entry);
    }
  }

  // One ordered queue per household. A failed refresh in one must not block another.
  async function drain(householdId: string) {
    const account = session;
    if (!confirmed && !(await me().catch(() => null))) return;
    while (account === session && !revoked.has(householdId)) {
      const delivered = await outbox.deliver(householdId, async () => {
        // A cancellation can finish while this tab waits for the household lock.
        if (cancelling.size) await outbox.settled();
        if (account !== session || revoked.has(householdId)) return false;
        const batch = entries.filter((e) => e.householdId === householdId).slice(0, MAX_BATCH);
        if (!batch.length || batch.some((e) => cancelling.has(e))) return false;
        return send(householdId, batch);
      });
      if (!delivered) return;
    }
  }

  async function settled() {
    do {
      await Promise.all(flushing.values());
      await outbox.settled();
    } while (flushing.size);
  }

  function flush() {
    outbox.retry();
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
    forget,
    me,
    applyAccount,
    storageFailed: outbox.failed,
    async hasUnsent() {
      if (entries.some((e) => !e.sent)) return true;
      const saved = await outbox.read();
      return outbox.failed() || saved.some((e) => !e.sent);
    },
    async load() {
      const account = session;
      const saved = await outbox.read();
      if (account === session && saved.length) change([...saved, ...entries]);
    },

    /** Starts flushing on reconnect, when the app comes back to the front, and every 30 s. */
    start(): () => void {
      const kick = () => {
        if (entries.length || outbox.failed()) void flush();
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

    /** Hears of every command that the server answered, and of every one that was refused. */
    onResult(listener: (end: CommandEnd) => void) {
      resultsListeners.add(listener);
      return () => {
        resultsListeners.delete(listener);
      };
    },

    leaving: () => leaving,
    /** While the server ends the session, those that wait are still sent, but no new one is taken. */
    setLeaving(next: boolean) {
      leaving = next;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    entries: () => entries,

    /**
     * Whether a command sent since the app opened has its effect: it waits or the server took it,
     * and no undo of it waits or was taken. A refusal shows in the same step as in the stock,
     * when the command leaves the outbox.
     *
     * Meant for commands this tab sent. It answers true without knowing in two cases: another tab
     * delivered the command and may have heard a refusal, or another tab took it back before
     * anyone sent it. The ids are kept until the session ends, a few dozen bytes for each command.
     */
    stands: (commandId: string) => holds(commandId) && !undos.get(commandId)?.some(holds),
    snapshots: snapshots as ReadonlyMap<string, Snapshot>,

    enqueue(householdId: string, items: readonly { command: Command; before?: Snapshot }[]) {
      if (revoked.has(householdId)) return;
      if (leaving)
        return turnDown({ status: "too_late", ids: items.map(({ command }) => command.id) });
      for (const { command, before } of items) {
        if (before) snapshots.set(command.id, before);
        if (command.type === "undo") noteUndo(command.event_id, command.id);
      }
      const added = items.map(({ command }) => ({ householdId, command }));
      outbox.append(added);
      change([...entries, ...added]);
      void flush();
    },

    /** A command the server has not seen yet is simply dropped. Otherwise the server undoes it.
     * Resolves once the local cancellation or compensation is reflected in `entries()`, with false
     * when the session is ending and nothing is taken back. */
    undo(householdId: string, commandId: string): Promise<boolean> {
      if (leaving) {
        turnDown({ status: "not_undone", id: commandId });
        return Promise.resolve(false);
      }
      const entry = entries.find(
        (e) => e.householdId === householdId && e.command.id === commandId,
      );
      if (entry && !entry.sent && !inFlight.has(entry)) {
        const active = cancelling.get(entry);
        if (active) return active.promise;
        const undo = { householdId, command: undoCommand(commandId) };
        const account = session;
        let settle!: () => void;
        const promise = new Promise<boolean>((resolve) => {
          settle = () => resolve(true);
          outbox.cancel(entry, undo, (compensate) => {
            cancelling.delete(entry);
            if (account !== session || revoked.has(householdId)) {
              settle();
              return;
            }
            if (compensate) {
              noteUndo(commandId, undo.command.id);
              change([...entries, undo]);
              void flush();
            } else {
              snapshots.delete(commandId);
              change(entries.filter((e) => e !== entry));
            }
            settle();
          });
        });
        // A synchronous `outbox.cancel` (e.g. without a userId) settles before we reach here.
        if (entries.includes(entry)) {
          cancelling.set(entry, { promise, settle });
        }
        return promise;
      }
      this.enqueue(householdId, [{ command: undoCommand(commandId) }]);
      return Promise.resolve(true);
    },

    flush,

    async deleteFood(householdId: string, command: DeleteFoodCommand | "refresh") {
      const account = session;
      if (command !== "refresh") {
        await flush();
        if (account !== session || revoked.has(householdId)) throw new Error("Session ended");
        if (entries.some((entry) => entry.householdId === householdId)) {
          throw new Error("Pending household changes");
        }
        const [result] = await data.send(householdId, [command]);
        if (account !== session || revoked.has(householdId)) throw new Error("Session ended");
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
        const sent = { householdId, command, sent: true };
        outbox.append([sent]);
        change([...entries, sent]);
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

    async clear(disposition: "retain" | "discard" = "discard") {
      session++;
      flushing.clear();
      revisions.clear();
      revoked.clear();
      checking = undefined;
      for (const pending of cancelling.values()) pending.settle();
      cancelling.clear();
      entries = [];
      snapshots.clear();
      accepted.clear();
      undos.clear();
      for (const listener of listeners) listener();
      await outbox.close(disposition);
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
