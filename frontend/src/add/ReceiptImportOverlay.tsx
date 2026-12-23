import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptEdge } from "../welcome/ReceiptEdge";
import { truncateFilename } from "./receiptFiles";
import "./ReceiptImportOverlay.css";

const LINES = [
  { id: "a", label: "w-14", price: "w-6" },
  { id: "b", label: "w-11", price: "w-5" },
  { id: "c", label: "w-16", price: "w-6" },
  { id: "d", label: "w-10", price: "w-5" },
] as const;

const STEP_KEYS = [
  "add.receipt.steps.smooth",
  "add.receipt.steps.decode",
  "add.receipt.steps.intelligence",
  "add.receipt.steps.prices",
  "add.receipt.steps.filter",
  "add.receipt.steps.places",
  "add.receipt.steps.fresh",
  "add.receipt.steps.list",
] as const;

const STEP_MS = 1800;

/**
 * Centered progress overlay shown while a receipt photo or eBon PDF is being recognized
 * or saved for later, so the user immediately sees work is in progress.
 */
export function ReceiptImportOverlay({
  status,
  fileName,
}: {
  status: string;
  fileName?: string | null;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setStep((current) => (current + 1) % STEP_KEYS.length);
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, []);

  const stepKey = STEP_KEYS[step] ?? STEP_KEYS[0];

  return (
    <div
      role="status"
      aria-busy="true"
      className="receipt-import-backdrop absolute inset-0 z-40 flex items-center justify-center bg-cam/55 px-6 backdrop-blur-[2px]"
    >
      <div className="receipt-import-card flex w-full max-w-[300px] flex-col items-center gap-4 rounded-[28px] border border-line bg-card px-6 py-7 text-center text-ink shadow-2xl">
        <div
          aria-hidden="true"
          className="relative flex w-full items-center justify-center overflow-hidden rounded-2xl bg-brand-soft px-6 py-5"
        >
          <div className="relative w-[124px] overflow-hidden">
            <div className="drop-shadow-[0_6px_10px_rgba(27,56,39,.14)]">
              <ReceiptEdge />
              <div className="bg-receipt px-3 py-2.5">
                <div className="mx-auto mb-2.5 h-1.5 w-12 rounded-full bg-receipt-ink/35" />
                <div className="flex flex-col gap-2 border-y border-dashed border-receipt-line py-2.5">
                  {LINES.map((line) => (
                    <div key={line.id} className="flex items-center justify-between gap-2">
                      <span className={`h-1.5 rounded-full bg-receipt-ink/45 ${line.label}`} />
                      <span className={`h-1.5 rounded-full bg-receipt-ink/30 ${line.price}`} />
                    </div>
                  ))}
                </div>
                <div className="mt-2.5 flex items-center justify-between">
                  <span className="h-2 w-9 rounded-full bg-receipt-ink/55" />
                  <span className="h-2 w-7 rounded-full bg-receipt-ink/55" />
                </div>
              </div>
              <ReceiptEdge flip />
            </div>
            <span className="receipt-beam-loop pointer-events-none absolute inset-x-0 inset-y-2" />
          </div>
        </div>
        <div className="flex max-w-full min-w-0 flex-col items-center gap-1">
          <p className="m-0 text-balance text-base font-extrabold leading-snug text-ink">
            {status}
          </p>
          {fileName && (
            <p
              title={fileName}
              className="m-0 max-w-full truncate text-xs font-semibold text-ink-2"
            >
              {truncateFilename(fileName)}
            </p>
          )}
          <p
            key={stepKey}
            aria-hidden="true"
            className="receipt-step-enter m-0 flex min-h-10 items-center justify-center text-balance text-sm font-semibold leading-snug text-ink-2"
          >
            {t(stepKey)}
          </p>
        </div>
      </div>
    </div>
  );
}
