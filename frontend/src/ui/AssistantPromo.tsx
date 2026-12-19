import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMcpTokens } from "../data/queries";
import { Icon } from "./Icon";

export type AssistantPlacement = "home" | "recipes" | "shopping";

/** Contextual, dismissible nudge to connect Claude, ChatGPT or Gemini. Hides automatically once
 * the household has an active AI connection or a member dismisses it. */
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
    <div className="relative flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3.5">
      <Link
        to="/h/$householdId/settings/$section"
        params={{ householdId, section: "mcp" }}
        className="pressable flex min-w-0 flex-1 items-center gap-3 text-ink no-underline"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="sparkle" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold">
            {t(`assistantPromo.${placement}.title`)}
          </span>
          <span className="block text-[13px] font-semibold text-ink-2">
            {t(`assistantPromo.${placement}.body`)}
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
      </Link>
      <button
        type="button"
        aria-label={t("assistantPromo.dismiss")}
        onClick={dismiss}
        className="pressable -mr-1.5 flex size-9 shrink-0 items-center justify-center rounded-full text-ink-2"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
