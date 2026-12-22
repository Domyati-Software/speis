import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, type ReceiptUpload, useParkReceipt, useReadReceipt } from "../data/queries";
import type { Receipt } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { PhotoDecodeError, shrinkPhotos } from "./photo";
import { PHOTO_STORES, RECEIPT_STORES, storeList } from "./ReceiptStores";
import { parkableReceipt, type ReceiptReview } from "./receipt";

/** The largest receipt PDF the server reads, as `MAX_BYTES` in receipts/routes.py. */
const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;

const RECEIPT_ERRORS = [
  "unsupported_receipt",
  "not_a_grocery_receipt",
  "unreadable_photo",
  "scanned_receipt",
  "not_a_pdf",
  "not_an_image",
] as const;

function receiptError(error: unknown, kind: ReceiptUpload["kind"]) {
  if (error instanceof PhotoDecodeError) return "not_an_image";
  if (!(error instanceof ApiError)) return "offline";
  if (error.status === 413) return "receipt_too_large";
  const known = RECEIPT_ERRORS.find((detail) => detail === error.detail) ?? "failed";
  return known === "unsupported_receipt" && kind === "photo" ? "unsupported_photo" : known;
}

type Reading = { kind: ReceiptUpload["kind"]; count: number; fileName?: string };

/** Gallery files still need shrinking. A cropped scan is ready for upload. */
type ReceiptSource = (ReceiptUpload & { fileName?: string }) | { kind: "gallery"; files: File[] };

function sourceFileName(source: ReceiptSource): string | undefined {
  if (source.kind === "pdf") return source.file instanceof File ? source.file.name : undefined;
  if (source.kind === "gallery") return source.files[0]?.name;
  if (source.kind === "photo") return source.fileName;
  return undefined;
}

/** Only the most recent read request may open review or clear its busy indicator. */
export function useReceiptImport(
  householdId: string,
  onRead: (receipt: Receipt, waitingId?: string) => void,
) {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const queryClient = useQueryClient();
  const readReceipt = useReadReceipt(householdId);
  const parkReceipt = useParkReceipt(householdId);
  const latestImport = useRef(0);
  const parkingRef = useRef(false);
  const [importing, setImporting] = useState<Reading | null>(null);
  const [parkingPhotos, setParkingPhotos] = useState(0);
  const [parking, setParking] = useState(false);

  const showReceiptError = (error: unknown, kind: ReceiptUpload["kind"]) => {
    if (error instanceof ApiError && error.detail === "empty_receipt") {
      toast({ message: t("add.receipt.empty"), tone: "error" });
      return;
    }
    toast({
      tone: "error",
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
      toast({ message: t("add.receipt.errors.receipt_too_large"), tone: "error" });
      return;
    }
    const ticket = ++latestImport.current;
    const kind = source.kind === "gallery" ? "photo" : source.kind;
    setImporting({
      kind,
      count: "files" in source ? source.files.length : 1,
      fileName: sourceFileName(source),
    });
    try {
      const read = await readReceipt(
        source.kind === "gallery"
          ? { kind: "photo", files: await shrinkPhotos(source.files) }
          : source,
      );
      if (ticket !== latestImport.current) return;
      if (read.items.length === 0) toast({ message: t("add.receipt.empty"), tone: "error" });
      else {
        onRead(read, source.kind === "waiting" ? source.id : undefined);
        return true;
      }
    } catch (error) {
      if (ticket !== latestImport.current) return;
      if (kind === "waiting" && error instanceof ApiError && error.status === 404) {
        toast({ message: t("add.waiting.gone"), tone: "error" });
        void queryClient.invalidateQueries({ queryKey: keys.waitingReceipts(householdId) });
        return;
      }
      showReceiptError(error, kind);
    } finally {
      if (ticket === latestImport.current) setImporting(null);
    }
  };

  const parkPhoto = async (files: Blob[]) => {
    setParkingPhotos((count) => count + 1);
    try {
      await parkReceipt({ kind: "photo", files });
      toast({ message: t("add.waiting.saved") });
    } catch (error) {
      showReceiptError(error, "photo");
    } finally {
      setParkingPhotos((count) => count - 1);
    }
  };

  const parkReview = async (review: ReceiptReview): Promise<boolean> => {
    if (parkingRef.current) return false;
    parkingRef.current = true;
    setParking(true);
    try {
      await parkReceipt({ kind: "reviewed", receipt: parkableReceipt(review) });
      toast({ message: t("add.waiting.saved") });
      return true;
    } catch (error) {
      showReceiptError(error, "pdf");
      return false;
    } finally {
      parkingRef.current = false;
      setParking(false);
    }
  };

  const busy = importing !== null || parkingPhotos > 0;
  const status =
    importing && importing.kind !== "waiting"
      ? importing.kind === "photo"
        ? t("add.receipt.readingPhotos", { count: importing.count })
        : t("add.receipt.reading")
      : parkingPhotos > 0
        ? t("add.receipt.savingLater")
        : null;

  const fileName = importing?.fileName ?? null;
  return { busy, status, fileName, parking, importReceipt, parkPhoto, parkReview };
}
