import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, type ReceiptUpload, useParkReceiptPhoto, useReadReceipt } from "../data/queries";
import type { Receipt } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { shrinkPhotos } from "./photo";
import { PHOTO_STORES, RECEIPT_STORES, storeList } from "./ReceiptStores";

/** The largest receipt PDF the server reads, as `MAX_BYTES` in receipts/routes.py. */
const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;

const RECEIPT_ERRORS = [
  "unsupported_receipt",
  "unreadable_photo",
  "scanned_receipt",
  "not_a_pdf",
  "not_an_image",
] as const;

function receiptError(error: unknown, kind: ReceiptUpload["kind"]) {
  if (!(error instanceof ApiError)) return "offline";
  if (error.status === 413) return "receipt_too_large";
  const known = RECEIPT_ERRORS.find((detail) => detail === error.detail) ?? "failed";
  return known === "unsupported_receipt" && kind === "photo" ? "unsupported_photo" : known;
}

/** What the status line says is being read or saved for later. */
export type Importing = { kind: ReceiptUpload["kind"]; count: number; action: "read" | "park" };

/** Gallery files still need shrinking. A cropped scan is ready for upload. */
type ReceiptSource = ReceiptUpload | { kind: "gallery"; files: File[] };

/** Only the most recent request may open review or clear the busy indicator. */
export function useReceiptImport(
  householdId: string,
  onRead: (receipt: Receipt, waitingId?: string) => void,
) {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const queryClient = useQueryClient();
  const readReceipt = useReadReceipt(householdId);
  const parkReceiptPhoto = useParkReceiptPhoto(householdId);
  const latestImport = useRef(0);
  const [importing, setImporting] = useState<Importing | null>(null);

  const showReceiptError = (error: unknown, kind: ReceiptUpload["kind"]) => {
    if (error instanceof ApiError && error.detail === "empty_receipt") {
      toast({ message: t("add.receipt.empty") });
      return;
    }
    toast({
      message: t(`add.receipt.errors.${receiptError(error, kind)}`, {
        stores: storeList(
          language,
          (kind === "photo" ? PHOTO_STORES : RECEIPT_STORES).map((store) => store.name),
        ),
      }),
    });
  };

  const importReceipt = async (source: ReceiptSource) => {
    if (source.kind === "pdf" && source.file.size > MAX_RECEIPT_BYTES) {
      toast({ message: t("add.receipt.errors.receipt_too_large") });
      return;
    }
    const ticket = ++latestImport.current;
    const kind = source.kind === "gallery" ? "photo" : source.kind;
    setImporting({ kind, count: "files" in source ? source.files.length : 1, action: "read" });
    try {
      const read = await readReceipt(
        source.kind === "gallery"
          ? { kind: "photo", files: await shrinkPhotos(source.files) }
          : source,
      );
      if (ticket !== latestImport.current) return;
      if (read.items.length === 0) toast({ message: t("add.receipt.empty") });
      else onRead(read, source.kind === "waiting" ? source.id : undefined);
    } catch (error) {
      if (ticket !== latestImport.current) return;
      if (kind === "waiting" && error instanceof ApiError && error.status === 404) {
        toast({ message: t("add.waiting.gone") });
        void queryClient.invalidateQueries({ queryKey: keys.waitingReceipts(householdId) });
        return;
      }
      showReceiptError(error, kind);
    } finally {
      if (ticket === latestImport.current) setImporting(null);
    }
  };

  const parkPhoto = async (files: Blob[]) => {
    const ticket = ++latestImport.current;
    setImporting({ kind: "photo", count: files.length, action: "park" });
    try {
      await parkReceiptPhoto(files);
      if (ticket !== latestImport.current) return;
      toast({ message: t("add.waiting.saved") });
    } catch (error) {
      if (ticket !== latestImport.current) return;
      showReceiptError(error, "photo");
    } finally {
      if (ticket === latestImport.current) setImporting(null);
    }
  };

  return { importing, importReceipt, parkPhoto };
}
