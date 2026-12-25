import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { currentStep, type ReceiptRow, reviewSteps, stepDone } from "./receipt";

/**
 * What to do on a household's first receipt, step by step, with what is still open. Only the step
 * the person is on says how.
 */
export function ReceiptSteps({
  rows,
  correcting,
  onClose,
}: {
  rows: readonly ReceiptRow[];
  /** The foods are in the stock already, so the button saves changes instead of adding. */
  correcting: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const steps = reviewSteps(rows);
  const current = currentStep(steps);
  const texts = {
    match: {
      title: t("add.receipt.steps.matchTitle"),
      body: t("add.receipt.steps.matchBody"),
      count: (count: number) => t("add.receipt.steps.matchOpen", { count }),
    },
    check: {
      title: t("add.receipt.steps.checkTitle"),
      body: t("add.receipt.steps.checkBody"),
      count: (count: number) => t("add.receipt.steps.checkOpen", { count }),
    },
    add: {
      title: t(correcting ? "ebon.save" : "add.receipt.steps.addTitle"),
      body: t(correcting ? "ebon.hint" : "add.receipt.steps.addBody"),
      count: (count: number) => t("add.receipt.steps.addOpen", { count }),
    },
  };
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
        {steps.map((step, index) => {
          const { kind, open } = step;
          const { title, body, count } = texts[kind];
          const done = stepDone(step);
          return (
            <li key={kind} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-sm font-extrabold"
              >
                {done ? <Icon name="check" size={16} strokeWidth={2.6} /> : index + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex items-baseline justify-between gap-2 text-sm font-extrabold">
                  <span className="min-w-0">{title}</span>
                  <span className="shrink-0 tabular-nums">
                    {done ? t("add.receipt.steps.done") : count(open)}
                  </span>
                </div>
                {kind === current && (
                  <p className="mt-0.5 mb-0 text-note font-semibold text-ink-2">{body}</p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
