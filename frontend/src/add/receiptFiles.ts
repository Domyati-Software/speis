import type { ChangeEvent } from "react";

export function receiptFileProps(onFiles: (files: File[]) => void) {
  return {
    type: "file",
    accept: "application/pdf,image/*",
    multiple: true,
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const files = [...(event.currentTarget.files ?? [])];
      event.currentTarget.value = "";
      if (files.length) onFiles(files);
    },
  };
}

export type ReceiptFiles =
  | { kind: "pdf"; file: File }
  | { kind: "photo"; file: File }
  | { kind: "photos"; files: File[] }
  | { kind: "invalid" };

const IMAGE_EXTENSION = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i;

function isPdf(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function isImage(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXTENSION.test(file.name);
}

/** Classifies files from a unified file picker or drag-and-drop into the right receipt flow. */
export function classifyReceiptFiles(files: readonly File[]): ReceiptFiles | null {
  const [first] = files;
  if (!first) return null;
  if (files.length === 1) {
    if (isPdf(first)) return { kind: "pdf", file: first };
    if (isImage(first)) return { kind: "photo", file: first };
    return { kind: "invalid" };
  }
  if (files.every(isImage)) return { kind: "photos", files: [...files] };
  return { kind: "invalid" };
}

/**
 * Truncates long filenames in the middle so the extension and trailing distinguisher stay readable
 * (e.g. `REWE-eBon-Fil…Beleg-9847.pdf`).
 */
export function truncateFilename(name: string, max = 32): string {
  const chars = Array.from(name);
  if (chars.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? Array.from(name.slice(dot)) : [];
  const tailLen = Math.min(Math.max(ext.length + 6, 8), Math.floor(max / 2));
  const headLen = Math.max(4, max - tailLen - 1);
  return `${chars.slice(0, headLen).join("")}…${chars.slice(chars.length - tailLen).join("")}`;
}
