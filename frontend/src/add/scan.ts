import { type Found, findReceipt } from "../scanner/findReceipt";
import { flatten } from "../scanner/flatten";
import { type Quad, scaleQuad } from "../scanner/quad";
import { fitted, LONG_EDGE } from "./photo";

/** The long edge the receipt is looked for at. */
const LOOK_EDGE = 360;
/** The long edge of the still that the receipt is flattened from. The far end of a receipt
 * seen at an angle needs more pixels than `LONG_EDGE`, and a 12 MP still at full size is 48 MB. */
const STILL_EDGE = 3000;
/** The long edge of the still on the check screen, which the phone draws quickly. */
const PREVIEW_EDGE = 1600;

/** `source` drawn on a canvas at most `longEdge` on its long edge. */
function drawn(source: ImageBitmap | HTMLVideoElement, longEdge: number, readBack = false) {
  const width = source instanceof ImageBitmap ? source.width : source.videoWidth;
  const height = source instanceof ImageBitmap ? source.height : source.videoHeight;
  const size = fitted(width, height, longEdge);
  const canvas = new OffscreenCanvas(Math.max(1, size.width), Math.max(1, size.height));
  const context = canvas.getContext("2d", { willReadFrequently: readBack });
  if (!context) throw new Error("no 2d canvas");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return { canvas, context, scale: canvas.width / width };
}

/** The pixels of `source` at most `longEdge` on its long edge, and the scale they are at. */
function pixelsOf(source: ImageBitmap | HTMLVideoElement, longEdge: number) {
  const { canvas, context, scale } = drawn(source, longEdge, true);
  return { pixels: context.getImageData(0, 0, canvas.width, canvas.height), scale };
}

/** What was found at `scale`, in the source's own pixels. */
const unscaled = (found: Found | null, scale: number): Found | null =>
  found && { ...found, quad: scaleQuad(found.quad, 1 / scale) };

/** The receipt in a still, in its own pixels. */
export function look(still: ImageBitmap): Found | null {
  const { pixels, scale } = pixelsOf(still, LOOK_EDGE);
  return unscaled(findReceipt(pixels), scale);
}

/**
 * Looks for the receipt in video frames in a worker. The page only draws each frame small, the
 * same way `look()` does, and hands the pixels over.
 */
export function frameLooker() {
  const worker = new Worker(new URL("./look.worker.ts", import.meta.url), { type: "module" });
  return {
    async look(video: HTMLVideoElement): Promise<Found | null> {
      const { pixels, scale } = pixelsOf(video, LOOK_EDGE);
      const found = await new Promise<Found | null>((resolve) => {
        worker.onmessage = (event: MessageEvent<Found | null>) => resolve(event.data);
        worker.onerror = () => resolve(null);
        const { width, height, data } = pixels;
        worker.postMessage({ width, height, data }, [data.buffer]);
      });
      return unscaled(found, scale);
    },
    stop: () => worker.terminate(),
  };
}

/** A still from the camera, at most `STILL_EDGE` on its long edge: the camera's own photo where
 * the browser offers one (Chrome on Android), which is sharper than the video, or else the
 * current video frame. */
export async function takeStill(video: HTMLVideoElement): Promise<ImageBitmap> {
  let still: ImageBitmap | undefined;
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (track && typeof ImageCapture === "function") {
    try {
      const photo = await new ImageCapture(track).takePhoto();
      still = await createImageBitmap(photo, { imageOrientation: "from-image" });
    } catch {
      // Some cameras refuse a photo while they stream. The video frame will do.
    }
  }
  return fitStill(still ?? (await createImageBitmap(video)));
}

export async function openPhoto(file: File): Promise<ImageBitmap> {
  return fitStill(await createImageBitmap(file, { imageOrientation: "from-image" }));
}

async function fitStill(still: ImageBitmap): Promise<ImageBitmap> {
  const size = fitted(still.width, still.height, STILL_EDGE);
  if (size.width === still.width) return still;
  const smaller = await createImageBitmap(still, {
    resizeWidth: size.width,
    resizeHeight: size.height,
    resizeQuality: "high",
  });
  still.close();
  return smaller;
}

/** The still as a JPEG the phone draws quickly, for checking its corners. */
export function preview(still: ImageBitmap): Promise<Blob> {
  return drawn(still, PREVIEW_EDGE).canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
}

/** The receipt inside `quad` of the still, flat and upright-edged, as a JPEG no larger than
 * the server reads. */
export async function flatPhoto(still: ImageBitmap, quad: Quad): Promise<Blob> {
  const { pixels } = pixelsOf(still, STILL_EDGE);
  const flat = flatten(pixels, quad, LONG_EDGE);
  const canvas = new OffscreenCanvas(flat.width, flat.height);
  canvas.getContext("2d")?.putImageData(new ImageData(flat.data, flat.width, flat.height), 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
}
