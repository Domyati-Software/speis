import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReceiptAddress } from "../data/queries";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/toast";
import { HINT_TEXT, Step, useServerChange } from "./parts";
import { ShortcutPreview } from "./ShortcutPreview";

export const APPLE_INTELLIGENCE_PROMPT = `Extract the purchased items from this supermarket receipt photo as a JSON dictionary with keys:
- is_receipt: true for a shop receipt (supermarket, drugstore, bakery, grocery delivery), false for anything else
- store: store name (e.g. rewe, aldi, edeka, kaufland, lidl, dm, rossmann, billa, hofer, spar, netto, penny, nahkauf, or other)
- lines: array of objects, each with:
  - text: exact printed product text (keep abbreviations and article numbers)
  - english: short English generic food name for every item (e.g. "Oranges", "Whole Milk", "Eggs", "Chicken Breast", "Butter")
  - units: integer item count (e.g. 2 for "2 Stk x 1,89", default 1, weighed items are 1)
  - amount: printed line total in EUR as a number (e.g. 2.18), or null if unreadable
Skip deposits (Pfand), empties (Leergut), coupons, discounts (Rabatt), and negative lines. Return only valid JSON.`;

/** The household's iPhone shortcut link and setup guide for Apple Intelligence receipt reading. */
export function ReceiptShortcut({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const change = useServerChange();
  const { receiptAddress, replace } = useReceiptAddress(householdId);
  const [replacing, setReplacing] = useState(false);

  if (!receiptAddress) return null;
  const { shortcut_url: shortcutUrl, shortcut_icloud_url: iCloudUrl } = receiptAddress;

  const renew = () => {
    setReplacing(true);
    toast({
      message: t("household.receiptShortcut.replaced"),
      undo: () => setReplacing(false),
      commit: () => {
        void change(() => replace.mutateAsync()).finally(() => setReplacing(false));
      },
    });
  };

  const pending = replacing || replace.isPending;
  return (
    <div className="receipt-shortcut grid min-w-0 grid-cols-1 gap-5 [overflow-wrap:anywhere]">
      <section className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-card p-4 sm:p-5">
        <h2 className="m-0 flex items-center gap-2 text-base font-extrabold">
          <Icon name="home" size={19} className="shrink-0 text-brand-ink" />
          {t("household.receiptShortcut.urlLabel")}
        </h2>
        <code className="select-all break-all rounded-xl bg-canvas p-3 font-mono text-xs font-semibold leading-relaxed tabular-nums">
          {shortcutUrl}
        </code>
        <div className="flex flex-wrap gap-2">
          {iCloudUrl && (
            <a
              href={iCloudUrl}
              target="_blank"
              rel="noreferrer"
              className={`${ACTION} w-full bg-brand text-white no-underline sm:w-auto`}
            >
              <Icon name="plus" size={18} className="shrink-0" />
              {t("household.receiptShortcut.addToShortcuts")}
            </a>
          )}
          <CopyButton
            text={shortcutUrl}
            label={t("household.receiptShortcut.copyLink")}
            message={t("household.receiptShortcut.copied")}
            primary={!iCloudUrl}
            disabled={pending}
          />
          <button
            type="button"
            disabled={pending}
            onClick={renew}
            aria-describedby="replace-hint"
            className={`${ACTION} text-ink-2 pointer-hover:bg-chip sm:ml-auto`}
          >
            <Icon name="undo" size={17} className="shrink-0" />
            {t("household.receiptShortcut.newLink")}
          </button>
        </div>
        <p id="replace-hint" className={HINT_TEXT}>
          {t("household.receiptShortcut.hint")}
        </p>
      </section>

      <section className="rounded-2xl border border-line bg-card">
        <div className="grid grid-cols-1 items-center gap-4 rounded-t-2xl border-b border-line bg-panel p-4 sm:grid-cols-2 sm:gap-6 sm:p-5">
          <div>
            <p className="m-0 mb-2 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.1em] text-brand-ink">
              <Icon name="sparkle" size={17} className="shrink-0" />
              {t("intelligence.appleShortcut.label")}
            </p>
            <h2 className="app-display m-0 mb-2 text-[26px] text-brand-ink">
              {t("household.receiptShortcut.name")}
            </h2>
            <p className="m-0 text-sm leading-relaxed text-ink-2">
              {t("household.receiptShortcut.intro")}
            </p>
          </div>
          <ShortcutPreview />
        </div>
        <ol
          className="m-0 list-none p-0 tabular-nums"
          aria-label={t("household.receiptShortcut.steps.title")}
        >
          <Step n={1} title={t("household.receiptShortcut.steps.create")}>
            <p className={HINT_TEXT}>
              {t(
                iCloudUrl
                  ? "household.receiptShortcut.steps.createWithLink"
                  : "household.receiptShortcut.steps.createHow",
              )}
            </p>
          </Step>
          <Step n={2} title={t("household.receiptShortcut.steps.photo")}>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.photoHow")}</p>
            <Tip
              icon="share"
              title={t("household.receiptShortcut.steps.shareSheet")}
              body={t("household.receiptShortcut.steps.shareSheetHint")}
            />
          </Step>
          <Step n={3} title={t("household.receiptShortcut.steps.model")}>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.modelHow")}</p>
            <div className="-ml-9 rounded-xl border border-line bg-canvas sm:ml-0">
              <div className="flex items-center justify-between border-b border-line p-1.5 sm:pl-3 max-sm:[&>button]:w-full">
                <span id="prompt-title" className="sr-only text-sm font-extrabold sm:not-sr-only">
                  {t("household.receiptShortcut.prompt")}
                </span>
                <CopyButton
                  text={APPLE_INTELLIGENCE_PROMPT}
                  label={t("household.receiptShortcut.copyPrompt")}
                  message={t("household.receiptShortcut.promptCopied")}
                  primary
                  disabled={pending}
                />
              </div>
              <section
                // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll the full prompt.
                tabIndex={0}
                aria-labelledby="prompt-title"
                className="m-0 max-h-44 overflow-y-auto rounded-b-xl"
              >
                <pre
                  lang="en"
                  className="m-0 whitespace-pre-wrap p-3 font-mono text-xs leading-relaxed text-ink"
                >
                  {APPLE_INTELLIGENCE_PROMPT}
                </pre>
              </section>
            </div>
          </Step>
          <Step n={4} title={t("household.receiptShortcut.steps.send")}>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.sendHow")}</p>
            <CopyButton
              text={shortcutUrl}
              label={t("household.receiptShortcut.copyUrl")}
              message={t("household.receiptShortcut.copied")}
              disabled={pending}
            />
            <Tip
              icon="bell"
              title={t("household.receiptShortcut.steps.notify")}
              body={t("household.receiptShortcut.steps.notifyHint")}
            />
          </Step>
        </ol>
      </section>
    </div>
  );
}

const ACTION =
  "pressable inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-center text-sm font-extrabold disabled:opacity-50 sm:px-3.5";

function CopyButton({
  text,
  label,
  message,
  primary,
  disabled,
}: {
  text: string;
  label: string;
  message: string;
  primary?: boolean;
  disabled: boolean;
}) {
  const toast = useToast();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
      toast({ message });
    } catch {
      setCopied(false);
      toast({ message: t("household.copyFailed"), tone: "error" });
    }
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      disabled={disabled}
      className={`${ACTION} self-start ${primary ? "bg-brand text-white" : "bg-brand-soft text-brand-ink pointer-hover:bg-panel"}`}
    >
      <span className="grid shrink-0 *:col-start-1 *:row-start-1 motion-safe:*:transition-[opacity,transform] motion-safe:*:duration-200 motion-safe:*:ease-(--ease-out)">
        <Icon
          name="copy"
          size={17}
          className={copied ? "opacity-0 motion-safe:transform-[scale(0.9)]" : ""}
        />
        <Icon
          name="check"
          size={17}
          strokeWidth={2.5}
          className={copied ? "" : "opacity-0 motion-safe:transform-[scale(0.9)]"}
        />
      </span>
      {label}
    </button>
  );
}

function Tip({ icon, title, body }: { icon: "share" | "bell"; title: string; body: string }) {
  return (
    <details className="group">
      <summary className="pressable flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl bg-canvas px-3 py-2 text-[13px] font-extrabold text-brand-ink pointer-hover:bg-chip [&::-webkit-details-marker]:hidden">
        <Icon name={icon} size={17} className="shrink-0" />
        {title}
        <Icon
          name="chevronDown"
          size={16}
          className="ml-auto shrink-0 group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-(--ease-out)"
        />
      </summary>
      <p className={`${HINT_TEXT} pt-2 leading-relaxed`}>{body}</p>
    </details>
  );
}
