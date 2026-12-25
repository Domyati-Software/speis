import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useMcpConnections } from "../data/mcpConnections";
import { Icon } from "./Icon";
import { useDismissed } from "./useDismissed";

export type AssistantPlacement = "home" | "recipes" | "shopping";

/** Dismissing the offer hides it on all tabs of this household. */
export function AssistantPromo({
  householdId,
  placement,
  onClose,
}: {
  householdId: string;
  placement: AssistantPlacement;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const [dismissed, dismiss] = useDismissed(`speis:mcpPromoDismissed:${householdId}`);
  const { connections, isLoading } = useMcpConnections(householdId, !dismissed);
  if (dismissed || isLoading || connections.length > 0) return null;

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
        onClick={() => {
          dismiss();
          onClose?.();
        }}
        className="pressable icon-button"
      >
        <Icon name="close" size={18} />
      </button>
    </section>
  );
}
