import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AssistantProviders } from "../../../../ui/AssistantProviders";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";

export const Route = createFileRoute("/h/$householdId/_tabs/intelligence")({
  component: IntelligencePage,
});

function IntelligencePage() {
  const { householdId } = Route.useParams();
  const { t } = useTranslation();
  const card =
    "pressable flex min-w-0 flex-col gap-3 rounded-[22px] border border-brand-ink/40 bg-[#faf6e9] p-4 text-ink no-underline hover:border-brand-ink dark:bg-card sm:p-5";
  return (
    <div className="tab-page mx-auto max-w-4xl">
      <div className="flex items-center gap-2.5">
        <BackHome householdId={householdId} />
        <h1 className="m-0 text-2xl font-extrabold">{t("intelligence.title")}</h1>
      </div>
      <p className="m-0 max-w-2xl text-sm font-semibold text-ink-2">{t("intelligence.intro")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Link to="/h/$householdId/remembers" params={{ householdId }} className={card}>
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
              <Icon name="leaf" size={20} />
            </span>
            <h2 className="m-0 text-lg font-extrabold leading-tight text-brand-ink">
              {t("remembers.title")}
            </h2>
          </div>
          <p className="m-0 text-[13px] font-semibold text-ink-2">
            {t("intelligence.remembersBody")}
          </p>
          <span className="mt-auto inline-flex min-h-9 items-center gap-2 text-sm font-extrabold text-brand-ink">
            {t("intelligence.remembersCta")}
            <Icon name="chevronRight" size={16} />
          </span>
        </Link>
        <Link to="/h/$householdId/assistant" params={{ householdId }} className={card}>
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
              <Icon name="sparkle" size={20} />
            </span>
            <h2 className="m-0 text-lg font-extrabold leading-tight text-brand-ink">
              {t("assistantPromo.cta")}
            </h2>
          </div>
          <p className="m-0 text-[13px] font-semibold text-ink-2">
            {t("intelligence.assistantBody")}
          </p>
          <AssistantProviders />
          <p className="m-0 text-xs font-semibold text-ink-2">{t("assistantPage.compatible")}</p>
          <span className="mt-auto inline-flex min-h-9 items-center gap-2 text-sm font-extrabold text-brand-ink">
            {t("intelligence.assistantCta")}
            <Icon name="chevronRight" size={16} />
          </span>
        </Link>
      </div>
    </div>
  );
}
