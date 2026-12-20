import { del, get, set } from "idb-keyval";

export const MAX_SHARED_FILES = 20;
export const SHARED_TTL_MS = 10 * 60 * 1000;

const STORAGE_KEY = "speis.sharedReceipt";

export type SharedReceiptAction =
  | { kind: "pdf"; file: File }
  | { kind: "scan"; file: File }
  | { kind: "gallery"; files: File[] }
  | { kind: "unsupported" };

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(file.name);
}

/** Routes shared files to the right receipt flow, or `null` when nothing was shared. */
export function classifySharedFiles(files: readonly File[]): SharedReceiptAction | null {
  if (files.length === 0) return null;
  const pdf = files.find(isPdfFile);
  if (pdf) return { kind: "pdf", file: pdf };
  const images = files.filter(isImageFile);
  if (images.length === 1 && images[0]) return { kind: "scan", file: images[0] };
  if (images.length > 1) return { kind: "gallery", files: images };
  return { kind: "unsupported" };
}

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
