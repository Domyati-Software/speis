import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMcpConnections } from "../data/mcpConnections";
import { AssistantProviders } from "./AssistantProviders";
import { Icon } from "./Icon";

export type AssistantPlacement = "home" | "recipes" | "shopping";

function readDismissed(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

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
  const storageKey = `speis:mcpPromoDismissed:${householdId}`;
  const [dismissedForKey, setDismissedForKey] = useState<string | null>(() =>
    readDismissed(storageKey) ? storageKey : null,
  );
  const dismissed = dismissedForKey === storageKey || readDismissed(storageKey);
  const { connections, isLoading } = useMcpConnections(householdId, !dismissed);
  if (dismissed || isLoading || connections.length > 0) return null;

  const dismiss = () => {
    setDismissedForKey(storageKey);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <section className="flex flex-col gap-2.5 rounded-3xl border border-line bg-panel p-4 text-brand-ink dark:bg-card">
      <div className="flex h-7 items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand px-2.5 py-1 text-xs font-extrabold text-white">
          <Icon name="sparkle" size={14} className="text-amber-fill" />
          {t("intelligence.title")}
        </span>
        <button
          type="button"
          aria-label={t("assistantPromo.dismiss")}
          onClick={dismiss}
          className="pressable -mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <h2 className="app-display m-0 max-w-lg text-2xl leading-[1.13]">
        {t(`assistantPromo.${placement}.title`)}
      </h2>
      <ul className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0 text-xs font-bold text-ink-2">
        {(["stock", "expiring", "shopping"] as const).map((knowledge, index) => (
          <li key={knowledge} className="inline-flex items-center gap-2">
            {index > 0 && <span aria-hidden="true">·</span>}
            {t(`assistantPromo.knowledge.${knowledge}`)}
          </li>
        ))}
      </ul>
      <div className="flex max-w-sm flex-col gap-1">
        <AssistantProviders />
        <span className="text-xs font-semibold text-ink-2">{t("assistantPromo.otherApps")}</span>
      </div>
      <Link
        to="/h/$householdId/assistant"
        params={{ householdId }}
        className="pressable inline-flex min-h-11 items-center justify-center gap-3 rounded-xl bg-brand px-4 text-sm font-extrabold text-white no-underline sm:self-start"
      >
        {t("assistantPromo.cta")}
        <Icon name="chevronRight" size={17} />
      </Link>
    </section>
  );
}
