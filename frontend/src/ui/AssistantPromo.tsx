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
    <section className="relative overflow-hidden rounded-3xl bg-[#1f4d36] p-5 text-[#fffdf5] sm:p-6">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-extrabold">
          <span className="flex size-8 items-center justify-center rounded-xl bg-white/15">
            <Icon name="sparkle" size={19} />
          </span>
          {t("household.mcp.title")}
        </span>
        <button
          type="button"
          aria-label={t("assistantPromo.dismiss")}
          onClick={dismiss}
          className="pressable -m-1.5 flex size-11 shrink-0 items-center justify-center rounded-full text-[#d3e6d8] hover:bg-white/10"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="grid items-center gap-4 md:grid-cols-[1.2fr_1fr] md:gap-8">
        <div className="flex flex-col items-start gap-3">
          <h2 className="app-display m-0 max-w-lg text-[26px] leading-tight sm:text-[32px]">
            {t(`assistantPromo.${placement}.title`)}
          </h2>
          <p className="m-0 max-w-lg text-sm font-semibold text-[#d3e6d8] sm:text-[15px]">
            {t(`assistantPromo.${placement}.body`)}
          </p>
          <Link
            to="/h/$householdId/settings/$section"
            params={{ householdId, section: "mcp" }}
            className="pressable inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#fffdf5] px-4 text-sm font-extrabold text-[#1f4d36] no-underline hover:bg-[#e2ece3]"
          >
            {t("assistantPromo.cta")}
            <Icon name="chevronRight" size={17} />
          </Link>
        </div>
        <div className="flex flex-col gap-2 rounded-2xl bg-black/10 p-3">
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {(["stock", "expiring", "shopping"] as const).map((knowledge) => (
              <li
                key={knowledge}
                className="rounded-full border border-white/25 px-2.5 py-1 text-xs font-bold text-[#d3e6d8]"
              >
                {t(`assistantPromo.knowledge.${knowledge}`)}
              </li>
            ))}
          </ul>
          <span className="text-xs font-bold text-[#d3e6d8]">
            {t("assistantPromo.exampleLabel")}
          </span>
          <p className="m-0 self-end rounded-2xl rounded-br-sm bg-white/15 px-4 py-3 text-[15px] font-bold">
            “{t(`assistantPromo.${placement}.prompt`)}”
          </p>
          <span className="text-xs font-bold text-[#d3e6d8]">{t("assistantPromo.badge")}</span>
        </div>
      </div>
    </section>
  );
}
