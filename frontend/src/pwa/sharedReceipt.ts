import { del, get, set } from "idb-keyval";

export const MAX_SHARED_FILES = 20;
export const SHARED_TTL_MS = 10 * 60 * 1000;

const STORAGE_KEY = "speis.sharedReceipt";

type StoredSharedReceipt = {
  files: File[];
  savedAt: number;
};

export type SharedReceiptStore = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  del: (key: string) => Promise<void>;
};

const defaultStore: SharedReceiptStore = {
  get: (key) => get(key),
  set: (key, value) => set(key, value),
  del: (key) => del(key),
};

/** Extracts non-empty `File` entries from `formData.getAll("files")`, capped at `maxFiles`. */
export function extractSharedFiles(formData: FormData, maxFiles = MAX_SHARED_FILES): File[] {
  const files: File[] = [];
  for (const entry of formData.getAll("files")) {
    if (entry instanceof File && entry.size > 0) {
      files.push(entry);
      if (files.length >= maxFiles) break;
    }
  }
  return files;
}

export async function saveSharedReceiptFiles(
  files: readonly File[],
  options: { now?: number; store?: SharedReceiptStore } = {},
): Promise<void> {
  const store = options.store ?? defaultStore;
  const payload: StoredSharedReceipt = {
    files: [...files],
    savedAt: options.now ?? Date.now(),
  };
  await store.set(STORAGE_KEY, payload);
}

function isStoredSharedReceipt(value: unknown): value is StoredSharedReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "savedAt" in value &&
    typeof value.savedAt === "number" &&
    "files" in value &&
    Array.isArray(value.files) &&
    value.files.every((entry) => entry instanceof File)
  );
}

/** Reads and deletes any pending shared receipt files, returning `[]` if missing or expired. */
export async function takeSharedReceiptFiles(
  options: { now?: number; store?: SharedReceiptStore } = {},
): Promise<File[]> {
  const store = options.store ?? defaultStore;
  const raw = await store.get(STORAGE_KEY);
  if (raw === undefined) return [];
  await store.del(STORAGE_KEY);
  if (!isStoredSharedReceipt(raw)) return [];
  const now = options.now ?? Date.now();
  if (now - raw.savedAt > SHARED_TTL_MS) return [];
  return raw.files;
}
