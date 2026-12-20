import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptEdge } from "../welcome/ReceiptEdge";

const LINES = [
  { id: "a", label: "w-14", price: "w-6" },
  { id: "b", label: "w-11", price: "w-5" },
  { id: "c", label: "w-16", price: "w-6" },
  { id: "d", label: "w-10", price: "w-5" },
] as const;

const STEP_KEYS = [
  "add.receipt.steps.smooth",
  "add.receipt.steps.decode",
  "add.receipt.steps.prices",
  "add.receipt.steps.filter",
  "add.receipt.steps.brands",
  "add.receipt.steps.match",
  "add.receipt.steps.places",
  "add.receipt.steps.fresh",
  "add.receipt.steps.list",
  "add.receipt.steps.almost",
] as const;

const STEP_MS = 1800;

/**
 * Centered progress overlay shown while a receipt photo or eBon PDF is being recognized
 * or saved for later, so the user immediately sees work is in progress.
 */
export function ReceiptImportOverlay({ status }: { status: string }) {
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
      aria-live="polite"
      aria-busy="true"
      className="absolute inset-0 z-40 flex items-center justify-center bg-cam/55 px-6 backdrop-blur-[2px] animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex w-full max-w-[300px] flex-col items-center gap-4 rounded-[28px] border border-line bg-card px-6 py-7 text-center text-ink shadow-2xl">
        <div
          aria-hidden="true"
          className="relative flex w-full items-center justify-center overflow-hidden rounded-2xl bg-brand-soft px-6 py-5"
        >
          <div className="relative w-[124px] overflow-hidden drop-shadow-[0_6px_10px_rgba(27,56,39,.14)]">
            <ReceiptEdge />
            <div className="bg-[#f8f4ea] px-3 py-2.5">
              <div className="mx-auto mb-2.5 h-1.5 w-12 rounded-full bg-[#26342a]/35" />
              <div className="flex flex-col gap-2 border-y border-dashed border-[#c7c0b0] py-2.5">
                {LINES.map((line) => (
                  <div key={line.id} className="flex items-center justify-between gap-2">
                    <span className={`h-1.5 rounded-full bg-[#26342a]/45 ${line.label}`} />
                    <span className={`h-1.5 rounded-full bg-[#26342a]/30 ${line.price}`} />
                  </div>
                ))}
              </div>
              <div className="mt-2.5 flex items-center justify-between">
                <span className="h-2 w-9 rounded-full bg-[#26342a]/55" />
                <span className="h-2 w-7 rounded-full bg-[#26342a]/55" />
              </div>
            </div>
            <ReceiptEdge flip />
            <span className="receipt-beam-loop pointer-events-none absolute inset-x-0 inset-y-2" />
          </div>
        </div>
        <div className="flex flex-col items-center gap-1">
          <p className="m-0 text-balance text-base font-extrabold leading-snug text-ink">
            {status}
          </p>
          <p
            key={stepKey}
            className="m-0 flex min-h-10 items-center justify-center text-balance text-sm font-semibold leading-snug text-ink-2 animate-[fade-in_240ms_ease-out]"
          >
            {t(stepKey)}
          </p>
        </div>
      </div>
    </div>
  );
}
