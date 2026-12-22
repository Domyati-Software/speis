/** The long edge the server reads a receipt photo at. */
export const LONG_EDGE = 2000;

/** The size a photo is drawn at so its long edge is at most `longEdge`. */
export function fitted(
  width: number,
  height: number,
  longEdge = LONG_EDGE,
): { width: number; height: number } {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export class PhotoDecodeError extends Error {}

/**
 * The photo upright as a JPEG no larger than the server reads, so a 12 MP photo uploads as a
 * few hundred KB and carries no location. Never upload an undecoded original.
 */
async function shrinkPhoto(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoDecodeError();
  }
  const { width, height } = fitted(bitmap.width, bitmap.height);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
}

/** The photos shrunk one after another: a full-size decode is tens of MB, and a phone that
 * decodes eight at once can run out of memory. */
export async function shrinkPhotos(files: File[]): Promise<Blob[]> {
  const shrunk: Blob[] = [];
  for (const file of files) shrunk.push(await shrinkPhoto(file));
  return shrunk;
}
