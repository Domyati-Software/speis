import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScanResult } from "../ui/model";
import { PrimaryButton, useLotName } from "../ui/parts";
import { CameraView, statusLine } from "./BarcodeCamera";
import { Sheet } from "./FoodSearch";
import { describedVariant, type MatchedScan } from "./unpack";
import { useCamera } from "./useCamera";

export function ReceiptBarcode({
  resolve,
  line,
  onConfirm,
  onClose,
}: {
  resolve: (code: string) => Promise<ScanResult>;
  line: string;
  onConfirm: (result: MatchedScan) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const [scan, setScan] = useState<"camera" | "resolving" | ScanResult>("camera");
  const video = useRef<HTMLVideoElement>(null);
  const { status, wake } = useCamera(video, {
    armed: scan === "camera",
    paused: scan !== "camera",
    onRead: async (code) => {
      if (scan !== "camera") return;
      setScan("resolving");
      setScan(await resolve(code));
    },
  });
  const title = t("add.receipt.scanPackage");

  return (
    <Sheet label={title} onClose={onClose} surface="card">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <h2 className="m-0 text-xl font-extrabold">{title}</h2>
        <p className="m-0 break-words text-sm font-bold text-ink-2">
          {t("add.printedLine", { line })}
        </p>
        {scan === "camera" ? (
          <div className="relative h-72 shrink-0 overflow-hidden rounded-2xl bg-cam text-white">
            <CameraView videoRef={video} status={status} flash={0} compact={false} onWake={wake} />
            <p className="absolute inset-x-3 bottom-1 text-center text-sm font-bold" role="status">
              {statusLine(status, t)}
            </p>
          </div>
        ) : scan === "resolving" ? (
          <p role="status">{t("add.resolving")}</p>
        ) : (
          <>
            <div className="rounded-2xl bg-canvas p-4" role="status">
              <p className="m-0 break-words font-extrabold">
                {scan.kind === "unknown"
                  ? t("add.receipt.noScanMatch")
                  : lotName(
                      scan.food,
                      scan.variant ?? describedVariant(scan.food, scan.productName),
                    )}
              </p>
              <p className="m-0 text-sm font-semibold text-ink-2">{scan.barcode}</p>
            </div>
            {scan.kind !== "unknown" && (
              <>
                <p className="m-0 text-sm font-semibold text-ink-2">
                  {t("add.receipt.rememberScan")}
                </p>
                <PrimaryButton icon="check" onClick={() => onConfirm(scan)}>
                  {t("add.receipt.useFood")}
                </PrimaryButton>
              </>
            )}
            <button
              type="button"
              className="pressable min-h-11 font-extrabold text-brand-ink"
              onClick={() => setScan("camera")}
            >
              {t("add.camera.retry")}
            </button>
          </>
        )}
        <button
          type="button"
          className="pressable min-h-11 font-extrabold text-ink-2"
          onClick={onClose}
        >
          {t("add.receipt.pickFood")}
        </button>
      </div>
    </Sheet>
  );
}
