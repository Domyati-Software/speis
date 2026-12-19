import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMcpTokens } from "../data/queries";
import { Icon } from "./Icon";

export type AssistantPlacement = "home" | "recipes" | "shopping";

/** Prominent, dismissible feature card promoting Speis's Claude/ChatGPT/Gemini connection.
 * Hides automatically once the household connects an assistant or dismisses it. */
export function AssistantPromo({
  householdId,
  placement,
}: {
  householdId: string;
  placement: AssistantPlacement;
}) {
  const { t } = useTranslation();
  const { tokens, isLoading } = useMcpTokens(householdId);
  const storageKey = `speis:mcpPromoDismissed:${householdId}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  });
  if (dismissed || isLoading || tokens.length > 0) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <section className="relative flex flex-col gap-3.5 rounded-3xl border border-brand/25 bg-[var(--panel)] p-5 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-xs font-extrabold text-brand-ink">
          <Icon name="sparkle" size={14} />
          {t("assistantPromo.badge")}
        </span>
        <button
          type="button"
          aria-label={t("assistantPromo.dismiss")}
          onClick={dismiss}
          className="pressable -m-1.5 flex size-9 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className="flex flex-col gap-1.5">
        <h2 className="app-display m-0 text-[22px] text-brand-ink leading-tight sm:text-[26px]">
          {t(`assistantPromo.${placement}.title`)}
        </h2>
        <p className="m-0 max-w-xl text-sm font-semibold text-ink-3 sm:text-[15px]">
          {t(`assistantPromo.${placement}.body`)}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
        <span className="inline-flex items-center rounded-full border border-line bg-canvas/80 px-3.5 py-1.5 text-[13px] font-bold text-ink">
          “{t(`assistantPromo.${placement}.prompt`)}”
        </span>
        <Link
          to="/h/$householdId/settings/$section"
          params={{ householdId, section: "mcp" }}
          className="pressable inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand px-4 text-sm font-extrabold text-white no-underline"
        >
          <Icon name="sparkle" size={16} />
          {t("assistantPromo.cta")}
          <Icon name="chevronRight" size={16} />
        </Link>
      </div>
    </section>
  );
}
