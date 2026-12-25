import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useMcpConnections } from "../data/mcpConnections";
import { AssistantProviders } from "./AssistantProviders";
import { useDismissed } from "./dismissed";
import { Icon } from "./Icon";

/** Whether to offer connecting Claude, ChatGPT or Gemini: until the household connects one or
 * dismisses the offer. Dismissing it on one screen hides it on all. */
export function useAssistantOffer(householdId: string) {
  const [dismissed, dismiss] = useDismissed(`speis:mcpPromoDismissed:${householdId}`);
  const { connections, isLoading } = useMcpConnections(householdId, !dismissed);
  const offered = dismissed ? false : isLoading ? undefined : connections.length === 0;
  return { offered, dismiss };
}

/** The offer in one line, so the same offer does not take over three screens. Eat soon carries
 * the whole card. */
export function AssistantPromo({
  householdId,
  placement,
}: {
  householdId: string;
  placement: "recipes" | "shopping";
}) {
  const { t } = useTranslation();
  const { offered, dismiss } = useAssistantOffer(householdId);
  if (!offered) return null;
  return (
    <section className="flex items-center gap-1 rounded-2xl border border-line bg-panel pr-1 text-brand-ink dark:bg-card">
      <Link
        to="/h/$householdId/assistant"
        params={{ householdId }}
        className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl py-2 pl-3.5 text-left text-sm font-extrabold text-brand-ink no-underline"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand text-amber-fill">
          <Icon name="sparkle" size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-bold text-ink-2">{t("intelligence.title")}</span>
          <span className="block leading-snug [overflow-wrap:anywhere]">
            {t(`assistantPromo.${placement}.title`)}
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
      </Link>
      <button
        type="button"
        aria-label={t("assistantPromo.dismiss")}
        onClick={dismiss}
        className="pressable icon-button"
      >
        <Icon name="close" size={18} />
      </button>
    </section>
  );
}

/** The whole offer, for Eat soon. */
export function AssistantCard({
  householdId,
  onDismiss,
}: {
  householdId: string;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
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
          onClick={onDismiss}
          className="pressable icon-button -mr-2"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <h2 className="app-display m-0 max-w-lg text-2xl leading-[1.13]">
        {t("assistantPromo.home.title")}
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
        className="pressable action-primary action-inline sm:self-start"
      >
        {t("assistantPromo.cta")}
        <Icon name="chevronRight" size={17} />
      </Link>
    </section>
  );
}
