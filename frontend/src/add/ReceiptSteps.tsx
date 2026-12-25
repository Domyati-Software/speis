import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import type { ReceiptRow } from "./receipt";
import { reviewSteps } from "./reviewSteps";

/**
 * What to do on a household's first receipt, step by step, with what is still open. Only the step
 * the person is on says how.
 */
export function ReceiptSteps({
  rows,
  onClose,
}: {
  rows: readonly ReceiptRow[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="relative shrink-0 rounded-2xl bg-brand-soft px-4 py-3 text-brand-ink"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label={t("add.receipt.steps.close")}
        className="pressable absolute top-0.5 right-0.5 flex size-11 items-center justify-center rounded-full"
      >
        <Icon name="close" size={16} />
      </button>
      <h2 id={titleId} className="m-0 pr-9 text-base font-extrabold">
        {t("add.receipt.steps.title")}
      </h2>
      <ol className="mt-2.5 mb-0 flex list-none flex-col gap-2.5 p-0">
        {reviewSteps(rows).map(({ kind, open, done, current }, index) => (
          <li key={kind} className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-sm font-extrabold"
            >
              {done ? <Icon name="check" size={16} strokeWidth={2.6} /> : index + 1}
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex items-baseline justify-between gap-2 text-sm font-extrabold">
                <span className="min-w-0">{t(`add.receipt.steps.${kind}Title`)}</span>
                <span className="shrink-0 tabular-nums">
                  {done
                    ? t("add.receipt.steps.done")
                    : t(`add.receipt.steps.${kind}Open`, { count: open })}
                </span>
              </div>
              {current && (
                <p className="mt-0.5 mb-0 text-note font-semibold text-ink-2">
                  {/* With nothing checked the button adds nothing, so the step says that instead. */}
                  {open === 0 ? t("add.receipt.steps.addNone") : t(`add.receipt.steps.${kind}Body`)}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
