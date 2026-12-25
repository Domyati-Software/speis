import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { useMailFailures } from "../data/queries";
import { useServerChange } from "../household/parts";
import { useLanguage } from "../ui/parts";
import { receiptFileProps } from "./receiptFiles";

export function FailedReceiptMail({
  mail,
  busy,
  onImport,
  focusPicker,
}: {
  mail: ReturnType<typeof useMailFailures>;
  busy: boolean;
  onImport: (files: File[]) => Promise<boolean | undefined>;
  focusPicker: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const change = useServerChange();
  const section = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<{ id: string; trigger: HTMLButtonElement } | null>(null);
  const { failures } = mail;
  if (!failures.length) return null;
  const dismiss = (id: string) =>
    change(
      (t) => t("ended.change.hint"),
      () => mail.dismiss(id),
    );
  function choose(id: string, trigger: HTMLButtonElement) {
    selected.current = { id, trigger };
    input.current?.click();
  }
  async function recover(files: File[]) {
    const row = selected.current;
    if (!row) return;
    if (await onImport(files)) await dismiss(row.id);
    else requestAnimationFrame(() => row.trigger.focus());
  }
  return (
    <div ref={section} className="mb-2 flex flex-col gap-2">
      <input hidden ref={input} disabled={busy} {...receiptFileProps(recover)} />
      {failures.map((failure, index) => (
        <article key={failure.id} className="rounded-2xl bg-card px-3.5 pt-3 pb-1">
          <p className="m-0 text-note font-semibold text-amber-ink">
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
              className="pressable action-text -mx-2"
              onClick={(event) => choose(failure.id, event.currentTarget)}
            >
              {t("add.waiting.choose")}
            </button>
            <button
              type="button"
              disabled={busy}
              data-tone="quiet"
              className="pressable action-text ml-auto -mx-2"
              onClick={async () => {
                if ((await dismiss(failure.id)).kind !== "saved") return;
                requestAnimationFrame(() => {
                  const rows =
                    section.current?.querySelectorAll<HTMLButtonElement>("[data-recover]");
                  const next = rows?.[index] ?? rows?.[index - 1];
                  if (next) next.focus();
                  else focusPicker();
                });
              }}
            >
              {t("add.waiting.dismiss")}
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}
