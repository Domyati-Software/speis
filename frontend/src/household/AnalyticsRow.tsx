import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { analyticsConfigQuery, isAnalyticsEnabled, shutdownAnalytics } from "../analytics/posthog";
import { useAnalyticsOptOut } from "../analytics/preference";
import { useData } from "../data/queries";
import { Icon } from "../ui/Icon";

/** Opt out of signed-in product analytics on this device. Hidden when analytics is disabled. */
export function AnalyticsRow() {
  const { t } = useTranslation();
  const query = useQuery(analyticsConfigQuery(useData()));
  const [optedOut, setOptedOut] = useAnalyticsOptOut();

  if (!isAnalyticsEnabled(query.data)) return null;

  const enabled = !optedOut;

  return (
    <div className="flex min-h-[64px] items-center gap-3 px-3.5 py-2">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
        <Icon name="chart" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold">{t("household.analytics.title")}</span>
        <span className="block text-[13px] font-semibold text-ink-2">
          {t("household.analytics.summary")}
        </span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={t("household.analytics.title")}
        onClick={() => {
          if (enabled) shutdownAnalytics();
          setOptedOut(enabled);
        }}
        className={`ph-no-capture relative h-8 w-[52px] shrink-0 cursor-pointer rounded-full transition-colors duration-150 focus-visible:outline-3 focus-visible:outline-[#4f9a73] ${enabled ? "bg-brand" : "bg-bar-off"}`}
      >
        <span className="sr-only">
          {t(enabled ? "household.analytics.on" : "household.analytics.off")}
        </span>
        <span
          aria-hidden="true"
          className={`absolute top-[3px] size-[26px] rounded-full bg-white shadow-sm transition-[left] duration-150 ${enabled ? "left-[23px]" : "left-[3px]"}`}
        />
      </button>
    </div>
  );
}
