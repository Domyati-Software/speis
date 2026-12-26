import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { type DateKind, durationLabel, formatDate } from "../ui/model";
import { useLanguage } from "../ui/parts";
import type { DateChoice } from "../ui/SetDateSheet";

/** How long a new product keeps: the category's estimate, or the date typed from the package. */
export function NewProductEstimate({
  days,
  dateKind,
  expiry,
  onSetDate,
}: {
  /** The category's shelf life in the chosen place, null when it has none. */
  days: number | null;
  dateKind: DateKind;
  expiry: DateChoice | null;
  /** Without it the package date cannot be set here. */
  onSetDate?: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const useBy = dateKind === "use_by";

  const estimate = () => {
    if (expiry) {
      const kind = t(useBy ? "expiry.useBy" : "expiry.bestBefore").toLowerCase();
      return {
        title: formatDate(expiry.expiresOn, language, "long"),
        badge: formatDate(expiry.expiresOn, language, "short"),
        body: t("flows.add.exactLine", { kind }),
      };
    }
    if (days === null) {
      return {
        title: t("flows.add.noEstimate"),
        badge: null,
        body: t("flows.add.noEstimateLine"),
      };
    }
    const when = `~ ${durationLabel(days, t)}`;
    return {
      title: t(useBy ? "flows.manual.binIt" : "flows.manual.checkIt", { when }),
      badge: when,
      body: t(useBy ? "flows.manual.useByBody" : "flows.manual.bestBeforeBody"),
    };
  };
  const { title, badge, body } = estimate();

  return (
    <div className="card-reveal overflow-hidden rounded-2xl bg-card">
      <div className="flex items-start gap-3 px-3.5 py-3 max-[15rem]:flex-wrap">
        <span className="min-w-0 flex-1 max-[15rem]:basis-full">
          <span className="block text-xl font-extrabold leading-tight">{title}</span>
          <span className="mt-0.5 block text-note font-semibold leading-snug text-ink-2">
            {body}
          </span>
        </span>
        {badge && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold tabular-nums ${useBy ? "border-danger-ink text-danger-ink" : "border-green-line text-brand-ink"}`}
          >
            {badge}
          </span>
        )}
      </div>
      {onSetDate && (
        <button
          type="button"
          onClick={onSetDate}
          className="pressable pointer-hover:bg-chip/50 flex min-h-11 w-full items-center gap-2 border-divider border-t px-3.5 py-2 text-left text-sm font-extrabold text-brand-ink max-[15rem]:flex-wrap max-[15rem]:justify-end"
        >
          <Icon name="calendar" size={18} />
          <span className="min-w-0 flex-1 leading-snug max-[15rem]:basis-40">
            {expiry ? t("detail.changeDate") : t(`flows.setDate.setPackageDate.${dateKind}`)}
          </span>
          {!expiry && (
            <span className="shrink-0 whitespace-nowrap font-semibold text-ink-2">
              {t("flows.setDate.optional")}
            </span>
          )}
          <Icon name="chevronRight" size={16} className="shrink-0 text-ink-2" />
        </button>
      )}
    </div>
  );
}
