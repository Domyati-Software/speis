import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../data/map";
import { type useMailFailures, useThrowAwayReceipt, useWaitingReceipts } from "../data/queries";
import { SMALL_BUTTON, useServerChange } from "../household/parts";
import { Icon } from "../ui/Icon";
import type { WaitingReceipt } from "../ui/model";
import { relativeDay } from "../ui/model";
import { useLanguage, useToday } from "../ui/parts";
import { useToast } from "../ui/toast";
import { storeName } from "./ReceiptStores";

const foldedKey = (householdId: string) => `speis.waiting.folded.${householdId}`;

function isFolded(householdId: string): boolean {
  try {
    return localStorage.getItem(foldedKey(householdId)) === "1";
  } catch {
    return false;
  }
}

function saveFolded(householdId: string, folded: boolean) {
  try {
    if (folded) localStorage.setItem(foldedKey(householdId), "1");
    else localStorage.removeItem(foldedKey(householdId));
  } catch {
    // Without storage the cards open again on the next visit, which is harmless.
  }
}

/**
 * "REWE receipt, arrived today, 14 items": one card per receipt that arrived by email, newest
 * first, until someone reviews it or throws it away. The row above them folds the cards away on
 * this phone and stays, with how many wait, so no receipt is ever out of sight.
 */
export function WaitingReceipts({
  householdId,
  onReview,
  mail,
  busy,
  onRecover,
}: {
  householdId: string;
  mail?: ReturnType<typeof useMailFailures>;
  busy?: boolean;
  onRecover?: (id: string, trigger: HTMLButtonElement) => void;
  onReview: (receipt: WaitingReceipt) => void;
}) {
  const receipts = useWaitingReceipts(householdId).data ?? [];
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const toast = useToast();
  const change = useServerChange();
  const throwAway = useThrowAwayReceipt(householdId);
  const [folded, setFolded] = useState(() => isFolded(householdId));
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const visible = receipts.filter((receipt) => !hidden.has(receipt.id));
  const failures = mail?.failures ?? [];
  const section = useRef<HTMLElement>(null);
  if (!failures.length && visible.length === 0) return null;
  const toggle = () => {
    saveFolded(householdId, !folded);
    setFolded(!folded);
  };
  const discard = (id: string) => {
    setHidden((current) => new Set(current).add(id));
    toast({
      message: t("add.waiting.thrownAway"),
      undo: () =>
        setHidden((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        }),
      commit: () => {
        void change(() => throwAway(id)).then((ok) => {
          if (!ok) {
            setHidden((current) => {
              const next = new Set(current);
              next.delete(id);
              return next;
            });
          }
        });
      },
    });
  };
  return (
    <section ref={section} aria-label={t("add.waiting.label")} className="flex flex-col gap-2">
      {failures.map((failure, index) => (
        <article key={failure.id} className="rounded-2xl bg-card px-3.5 pt-3 pb-1">
          <p className="m-0 text-[13px] font-semibold text-amber-ink">
            {t(failure.reason === "no_pdf" ? "add.waiting.noPdf" : "add.waiting.unreadable")} ·{" "}
            <time dateTime={failure.received_at}>
              {new Date(failure.received_at).toLocaleString(language, {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </time>
          </p>
          <div className="flex flex-wrap gap-x-2">
            <button
              type="button"
              data-recover=""
              disabled={busy}
              className="pressable min-h-11 text-sm font-extrabold text-brand-ink"
              onClick={(event) => onRecover?.(failure.id, event.currentTarget)}
            >
              {t("add.waiting.choose")}
            </button>
            <button
              type="button"
              disabled={busy}
              className="pressable ml-auto min-h-11 text-sm font-extrabold text-ink-2"
              onClick={async () => {
                if (!mail || !(await change(() => mail.dismiss(failure.id)))) return;
                requestAnimationFrame(() => {
                  const rows = section.current?.querySelectorAll<HTMLButtonElement>(
                    "[data-recover],button[aria-expanded]",
                  );
                  (
                    rows?.[index] ??
                    rows?.[index - 1] ??
                    document.querySelector<HTMLInputElement>(".receipt-pdf input")
                  )?.focus();
                });
              }}
            >
              {t("add.waiting.dismiss")}
            </button>
          </div>
        </article>
      ))}
      {visible.length > 0 && (
        <button
          type="button"
          aria-expanded={!folded}
          onClick={toggle}
          className="pressable flex min-h-11 items-center gap-2.5 rounded-2xl bg-card px-3.5 text-left text-ink"
        >
          <Icon name="receipt" size={18} className="text-brand-ink" />
          <span className="flex-1 text-sm font-extrabold">
            {t("add.waiting.count", { count: visible.length })}
          </span>
          <span className="text-[13px] font-bold text-ink-2">
            {folded ? t("add.waiting.unfold") : t("add.waiting.fold")}
          </span>
          <Icon name={folded ? "chevronDown" : "chevronUp"} size={18} className="text-ink-2" />
        </button>
      )}
      {folded
        ? null
        : visible.map((receipt) => {
            const store = storeName(receipt.store);
            const title = store ? t("add.waiting.title", { store }) : t("add.waiting.titleOther");
            const when = relativeDay(localDate(receipt.receivedAt), today, t, language);
            return (
              <article
                key={receipt.id}
                aria-label={title}
                className="flex flex-col gap-2.5 rounded-2xl bg-card p-3.5 text-ink"
              >
                <div className="flex items-center gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                    <Icon name="receipt" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-extrabold">{title}</span>
                    <span className="block text-[13px] font-semibold text-ink-2">
                      {t("add.waiting.arrived", { when })} ·{" "}
                      {t("add.waiting.items", { count: receipt.lines })}
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button type="button" onClick={() => onReview(receipt)} className={SMALL_BUTTON}>
                    <Icon name="eye" size={16} />
                    {t("add.waiting.review")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void discard(receipt.id)}
                    className="pressable ml-auto inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm font-extrabold text-danger-ink"
                  >
                    <Icon name="bin" size={16} />
                    {t("add.waiting.throwAway")}
                  </button>
                </div>
              </article>
            );
          })}
    </section>
  );
}
