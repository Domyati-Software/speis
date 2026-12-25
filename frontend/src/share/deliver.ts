/** True where the phone's share sheet takes a picture. Desktop browsers often have no share sheet, or
 * one that takes only text. Known without the picture, so the actions stand still while it is drawn. */
export function canSharePictures(): boolean {
  const files = [new File(["-"], "speis.png", { type: "image/png" })];
  return typeof navigator.share === "function" && navigator.canShare?.({ files }) === true;
}

/** Opens the share sheet. Closing it without sending is a choice, not a failure. */
export async function shareFile(
  file: File,
  text?: string,
): Promise<"shared" | "cancelled" | "failed"> {
  try {
    await navigator.share({ files: [file], ...(text !== undefined && { text }) });
    return "shared";
  } catch (error) {
    return error instanceof DOMException && error.name === "AbortError" ? "cancelled" : "failed";
  }
}

export function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  // Safari starts the download after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Copies the picture, or `text` where the browser cannot copy pictures. */
export async function copyFile(file: File, text: string): Promise<"image" | "text" | "failed"> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ [file.type]: file })]);
    return "image";
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      return "text";
    } catch {
      return "failed";
    }
  }
}
