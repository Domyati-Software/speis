import { del, get, update } from "idb-keyval";
import type { Command } from "./speis";

/** Sent entries keep their optimistic projection until stock shows the result. */
export type OutboxEntry = { householdId: string; command: Command; sent?: boolean };
type Stored = OutboxEntry & {
  claimedUntil?: number;
  /** Someone agreed to sign out without it, which has not ended yet. No tab sends anything until
   * then. The time lets another tab go on if this one was closed. */
  heldUntil?: number;
};
type Rows = Map<string, Stored>;
const id = (entry: OutboxEntry) => `${entry.householdId}:${entry.command.id}`;
const rowsOf = (entries: Stored[] = []) => new Map(entries.map((e) => [id(e), e]));
const CLAIM_MS = 30_000;

type Edit = {
  apply: (rows: Rows) => void;
  committed?: () => void;
  added?: readonly OutboxEntry[];
};

const keyOf = (userId: string) => `speis.outbox.${userId}`;

/** What waits for this person's next session: neither what the server has nor what they agreed to
 * lose. */
const keep = (row: Stored) => !row.sent && !row.heldUntil;

/** For a session that ended while no page of it was open. */
export const endOutbox = (userId: string) =>
  update<Stored[]>(keyOf(userId), (saved = []) => saved.filter(keep));

/** Each transaction replays outstanding edits against the latest account record.
 * Only the committed prefix leaves the journal, including when the UI is empty. */
export function createOutbox(userId: string | null, notify: () => void) {
  const key = userId && keyOf(userId);
  const pending: Edit[] = [];
  const locks = globalThis.window?.navigator?.locks;
  let writing: Promise<void> | undefined;
  let failed = false;

  function report(value: boolean) {
    if (failed === value) return;
    failed = value;
    notify();
  }

  async function write() {
    if (!key) return;
    while (pending.length) {
      const edits = pending.slice();
      try {
        await update<Stored[]>(key, (saved) => {
          const rows = rowsOf(saved);
          for (const edit of edits) edit.apply(rows);
          return [...rows.values()];
        });
      } catch {
        report(true);
        // An edit arriving while this transaction failed gets its own attempt.
        if (pending.length === edits.length) break;
        continue;
      }
      pending.splice(0, edits.length);
      report(false);
      for (const edit of edits) edit.committed?.();
    }
  }

  function retry() {
    if (!pending.length || writing) return;
    writing = write().finally(() => {
      writing = undefined;
      if (!failed) retry();
    });
  }

  function record(edit: Edit) {
    if (!key) return;
    pending.push(edit);
    retry();
  }

  async function settled() {
    while (writing) await writing;
  }

  async function read(): Promise<{ entries: OutboxEntry[]; held: boolean }> {
    if (!key) return { entries: [], held: false };
    await settled();
    try {
      const saved = (await get<Stored[]>(key)) ?? [];
      return {
        entries: saved.map(({ claimedUntil: _, heldUntil: __, ...entry }) => entry),
        held: saved.some((row) => row.heldUntil),
      };
    } catch {
      report(true);
      return { entries: [], held: false };
    }
  }

  return {
    settled,
    retry,
    read,
    failed: () => failed,
    append(added: readonly OutboxEntry[]) {
      record({
        added,
        apply(rows) {
          for (const entry of added) if (!rows.has(id(entry))) rows.set(id(entry), entry);
        },
      });
    },
    forget(householdId: string) {
      record({
        apply(rows) {
          for (const [k, e] of rows) if (e.householdId === householdId) rows.delete(k);
        },
      });
    },
    finish(batch: readonly OutboxEntry[], result: "remove" | "sent" | "release", claim?: number) {
      record({
        apply(rows) {
          for (const entry of batch) {
            const saved = rows.get(id(entry));
            if (!saved) continue;
            if (result === "remove") rows.delete(id(entry));
            else if (result === "sent") rows.set(id(entry), { ...entry, sent: true });
            else if (saved.claimedUntil === claim) delete saved.claimedUntil;
          }
        },
      });
    },

    /** Marks every command that is unsent right now, also those of other tabs. */
    hold() {
      const heldUntil = Date.now() + CLAIM_MS;
      record({
        apply(rows) {
          for (const [key, row] of rows) if (!row.sent) rows.set(key, { ...row, heldUntil });
        },
      });
    },
    release() {
      record({
        apply(rows) {
          for (const row of rows.values()) delete row.heldUntil;
        },
      });
    },

    // If a sender won the race, keep the original ahead of its compensating undo.
    // A missing entry may already be acknowledged by a different tab.
    cancel(entry: OutboxEntry, undo: OutboxEntry, done: (compensate: boolean) => void) {
      if (!key) return done(false);
      let compensate = false;
      record({
        apply(rows) {
          const saved = rows.get(id(entry));
          compensate = !saved || !!saved.sent || !!saved.claimedUntil;
          if (compensate) rows.set(id(undo), undo);
          else rows.delete(id(entry));
        },
        committed: () => done(compensate),
      });
    },

    /** Navigation releases Web Locks immediately. A replacement page can recover a
     * partially delivered batch without projecting it twice until the next retry. */
    async deliver(householdId: string, send: () => Promise<boolean>) {
      if (!key || !locks) return send();
      return locks.request(`${key}.${householdId}`, async () => {
        try {
          return await send();
        } finally {
          await settled();
        }
      });
    },

    /** Taking a batch and cancelling a row compete in IndexedDB. Without Web Locks
     * the stored deadline lets another tab recover an abandoned delivery. */
    async claim(batch: readonly OutboxEntry[]) {
      const unsent = batch.filter((e) => !e.sent);
      if (!key || !unsent.length) return { entries: unsent };
      await settled();
      if (pending.length) {
        // Only a new edit which never reached storage can safely bypass the
        // cross-tab check. Never send a stale copy after a failed cancellation.
        const local = new Set(pending.flatMap((edit) => edit.added ?? []));
        return unsent.every((e) => local.has(e)) ? { entries: unsent } : undefined;
      }
      const until = Date.now() + CLAIM_MS;
      let entries: OutboxEntry[] | undefined;
      try {
        await update<Stored[]>(key, (saved = []) => {
          if (saved.some((row) => (row.heldUntil ?? 0) > Date.now())) return saved;
          const rows = rowsOf(saved);
          const queued = unsent.filter((e) => {
            const row = rows.get(id(e));
            return row && !row.sent;
          });
          if (!locks && queued.some((e) => (rows.get(id(e))?.claimedUntil ?? 0) > Date.now()))
            return saved;
          entries = queued;
          for (const e of queued) rows.set(id(e), { ...e, claimedUntil: until });
          return [...rows.values()];
        });
        report(false);
        return entries && { entries, until };
      } catch {
        report(true);
        return undefined;
      }
    },

    async close(disposition: "retain" | "discard") {
      record({
        apply(rows) {
          for (const [key, row] of rows) if (!keep(row)) rows.delete(key);
        },
      });
      await settled();
      pending.length = 0;
      failed = false;
      if (key && disposition === "discard") await del(key).catch(() => undefined);
    },
  };
}
