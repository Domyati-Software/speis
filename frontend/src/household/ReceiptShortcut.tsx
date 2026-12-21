import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useReceiptAddress } from "../data/queries";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/toast";
import { HINT_TEXT, SMALL_BUTTON, Step, useCopy, useServerChange } from "./parts";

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
  const copy = useCopy();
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

  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-2xl bg-card">
        <div className="flex flex-col gap-2.5 px-3.5 py-3">
          <span>
            <span className="block text-[13px] font-bold text-ink-2">
              {t("household.receiptShortcut.urlLabel")}
            </span>
            <span className="block break-all font-mono text-xs font-bold text-ink">
              {shortcutUrl}
            </span>
          </span>
          <div className="flex flex-wrap gap-2">
            {iCloudUrl && (
              <a
                href={iCloudUrl}
                target="_blank"
                rel="noreferrer"
                className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-brand px-3.5 text-sm font-extrabold text-white no-underline"
              >
                <Icon name="plus" size={16} />
                {t("household.receiptShortcut.addToShortcuts")}
              </a>
            )}
            <button
              type="button"
              onClick={() => void copy(shortcutUrl, t("household.receiptShortcut.copied"))}
              className={SMALL_BUTTON}
            >
              <Icon name="copy" size={16} />
              {t("household.receiptShortcut.copyLink")}
            </button>
            <button
              type="button"
              disabled={replace.isPending || replacing}
              onClick={renew}
              className={SMALL_BUTTON}
            >
              <Icon name="undo" size={16} />
              {t("household.receiptShortcut.newLink")}
            </button>
          </div>
          <p className={HINT_TEXT}>{t("household.receiptShortcut.hint")}</p>
        </div>

        <ol
          className="m-0 list-none border-divider border-t p-0"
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
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.shareSheetHint")}</p>
          </Step>
          <Step n={3} title={t("household.receiptShortcut.steps.model")}>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.modelHow")}</p>
            <pre className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl bg-canvas p-3 font-mono text-xs font-semibold text-ink">
              {APPLE_INTELLIGENCE_PROMPT}
            </pre>
            <button
              type="button"
              onClick={() =>
                void copy(APPLE_INTELLIGENCE_PROMPT, t("household.receiptShortcut.promptCopied"))
              }
              className={`${SMALL_BUTTON} self-start`}
            >
              <Icon name="copy" size={16} />
              {t("household.receiptShortcut.copyPrompt")}
            </button>
          </Step>
          <Step n={4} title={t("household.receiptShortcut.steps.send")}>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.sendHow")}</p>
            <p className={HINT_TEXT}>{t("household.receiptShortcut.steps.notifyHint")}</p>
          </Step>
        </ol>
      </div>
    </section>
  );
}
