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
  if (files.length === 0) return null;
  if (files.length === 1) {
    const file = files[0] as File;
    if (isPdf(file)) return { kind: "pdf", file };
    if (isImage(file)) return { kind: "photo", file };
    return { kind: "invalid" };
  }
  if (files.every(isImage)) return { kind: "photos", files: [...files] };
  return { kind: "invalid" };
}
