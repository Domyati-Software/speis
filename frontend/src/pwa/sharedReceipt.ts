import { del, get, keys, set } from "idb-keyval";
import { classifyReceiptFiles } from "../add/receiptFiles";

export const SHARED_TTL_MS = 10 * 60 * 1000;
const PREFIX = "speis.sharedReceipt.";
const MIB = 1024 * 1024;
export const MAX_PDF_BYTES = 2 * MIB;

export type ShareSearch = { shared?: boolean; shareId?: string };

export function shareSearch({ shared, shareId }: Record<string, unknown>): ShareSearch {
  if (shared !== true && shared !== "true" && shared !== 1 && shared !== "1") return {};
  return { shared: true, ...(typeof shareId === "string" ? { shareId } : {}) };
}

export function sharedBatch(files: File[]) {
  if (files.length > 8 || files.some((file) => !file.size)) return null;
  const picked = classifyReceiptFiles(files);
  if (!picked || picked.kind === "invalid") return null;
  if (picked.kind === "pdf") return picked.file.size <= MAX_PDF_BYTES ? picked : null;
  if (files.reduce((sum, file) => sum + file.size, 0) > 16 * MIB) return null;
  return { kind: "gallery" as const, files };
}

type Entry = { files: File[]; expires: number };
export type SharedReceiptStore = {
  get: (key: string) => Promise<Entry | undefined>;
  set: (key: string, value: Entry) => Promise<void>;
  del: (key: string) => Promise<void>;
  keys: () => Promise<IDBValidKey[]>;
};
const db: SharedReceiptStore = { get, set, del, keys };

export async function loadShare(id: string, store = db) {
  const key = PREFIX + id;
  const entry = await store.get(key);
  if (!entry) return;
  if (Date.now() < entry.expires) return entry.files;
  await store.del(key);
}

// Sweep abandoned handoffs too, including shares whose tab closed during sign-in.
export async function saveShare(files: File[], store = db) {
  await Promise.all(
    (await store.keys()).map(async (key) => {
      if (typeof key === "string" && key.startsWith(PREFIX))
        await loadShare(key.slice(PREFIX.length), store);
    }),
  );
  const id = crypto.randomUUID();
  // Allow time for account setup. A failed read gets a shorter retry window.
  await store.set(PREFIX + id, { files, expires: Date.now() + 60 * 60 * 1000 });
  return id;
}

export function retainShare(id: string, files: File[], store = db) {
  return store.set(PREFIX + id, { files, expires: Date.now() + SHARED_TTL_MS });
}

export function clearShare(id: string, store = db) {
  return store.del(PREFIX + id);
}

/** A successful read with a waiting ID is the server's acknowledgement of storage. */
export function sharedReviewDestination(receipt: { waitingId: string | null }, later: boolean) {
  return later && receipt.waitingId ? "waiting" : "review";
}
