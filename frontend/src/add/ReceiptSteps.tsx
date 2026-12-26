import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import type { ReceiptRow } from "./receipt";
import { reviewSteps } from "./reviewSteps";

/**
 * What to do on a household's first receipt: one line with the step the person is on, which opens
 * to all steps with what is still open. Only the current step says how.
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
  const [open, setOpen] = useState(false);
  const steps = reviewSteps(rows);
  return (
    <section
      aria-labelledby={titleId}
      className="shrink-0 rounded-2xl bg-brand-soft text-brand-ink"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-12 w-full items-center gap-2 px-3.5 py-2 text-left text-sm font-bold max-[15rem]:flex-wrap"
      >
        <span id={titleId} className="min-w-0 flex-1 font-extrabold max-[15rem]:basis-full">
          {t("add.receipt.steps.title")}
        </span>
        <span className="tabular-nums">
          {t("add.receipt.steps.progress", {
            step: steps.findIndex((step) => step.current) + 1,
            total: steps.length,
          })}
        </span>
        <Icon name={open ? "chevronUp" : "chevronDown"} size={18} className="shrink-0" />
      </button>
      {open && (
        <div className="px-3.5 pt-1 pb-2">
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {steps.map(({ kind, open: left, done, current }, index) => (
              <li key={kind} className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-sm font-extrabold max-[20rem]:size-[1.75em]"
                >
                  {done ? <Icon name="check" size={16} strokeWidth={2.6} /> : index + 1}
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex items-baseline justify-between gap-x-2 text-sm font-extrabold max-[20rem]:flex-wrap">
                    <span className="min-w-0">{t(`add.receipt.steps.${kind}Title`)}</span>
                    <span className="shrink-0 tabular-nums">
                      {done
                        ? t("add.receipt.steps.done")
                        : t(`add.receipt.steps.${kind}Open`, { count: left })}
                    </span>
                  </div>
                  {current && (
                    <p className="mt-0.5 mb-0 text-note font-semibold text-ink-2">
                      {/* With nothing checked the button adds nothing, so the step says that. */}
                      {left === 0
                        ? t("add.receipt.steps.addNone")
                        : t(`add.receipt.steps.${kind}Body`)}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <button type="button" onClick={onClose} className="pressable action-text mt-1 -ml-2">
            <Icon name="close" size={14} />
            {t("add.receipt.steps.close")}
          </button>
        </div>
      )}
    </section>
  );
}
