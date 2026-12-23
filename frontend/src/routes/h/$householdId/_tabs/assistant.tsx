import { createFileRoute } from "@tanstack/react-router";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { McpSettings } from "../../../../household/McpSettings";
import { useCopy } from "../../../../household/parts";
import { AssistantProviders } from "../../../../ui/AssistantProviders";
import { GroceryPhotoExample } from "../../../../ui/GroceryPhotoExample";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon, type IconName } from "../../../../ui/Icon";

export const Route = createFileRoute("/h/$householdId/_tabs/assistant")({
  component: AssistantPage,
});

type Scenario = {
  id: string;
  icon: IconName;
  title: ParseKeys;
  body: ParseKeys;
} & ({ prompt: ParseKeys } | { illustration: "purchasePhoto" });
const SCENARIOS = [
  {
    id: "purchasePhoto",
    icon: "camera",
    title: "assistantPage.purchasePhoto.title",
    body: "assistantPage.purchasePhoto.body",
    illustration: "purchasePhoto",
  },
  {
    id: "eatSoon",
    icon: "leaf",
    title: "assistantPage.eatSoon.title",
    body: "assistantPage.eatSoon.body",
    prompt: "assistantPage.eatSoon.prompt",
  },
  {
    id: "cook",
    icon: "book",
    title: "assistantPage.cook.title",
    body: "assistantPage.cook.body",
    prompt: "assistantPage.cook.prompt",
  },
  {
    id: "stock",
    icon: "box",
    title: "assistantPage.stock.title",
    body: "assistantPage.stock.body",
    prompt: "assistantPage.stock.prompt",
  },
  {
    id: "shopping",
    icon: "basket",
    title: "assistantPage.shopping.title",
    body: "assistantPage.shopping.body",
    prompt: "assistantPage.shopping.prompt",
  },
  {
    id: "used",
    icon: "check",
    title: "assistantPage.used.title",
    body: "assistantPage.used.body",
    prompt: "assistantPage.used.prompt",
  },
] as const satisfies readonly Scenario[];

function AssistantPage() {
  const { householdId } = Route.useParams();
  const { t } = useTranslation();
  const copy = useCopy();
  return (
    <div className="tab-page mx-auto max-w-4xl">
      <div className="flex items-center gap-2.5">
        <BackHome
          householdId={householdId}
          fallback="/h/$householdId/intelligence"
          label={t("common.back")}
        />
        <h1 className="m-0 text-2xl font-extrabold">{t("assistantPromo.cta")}</h1>
      </div>
      <section className="flex flex-col gap-4 rounded-3xl border border-line bg-panel p-5 dark:bg-card sm:p-7">
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-brand px-3 py-1 text-xs font-extrabold text-white">
          <Icon name="sparkle" size={15} className="text-amber-fill" />
          {t("assistantPage.kicker")}
        </span>
        <h2 className="app-display m-0 max-w-xl text-[30px] text-brand-ink leading-tight sm:text-[40px]">
          {t("assistantPromo.home.title")}
        </h2>
        <p className="m-0 max-w-xl text-sm font-semibold text-ink-2 sm:text-base">
          {t("assistantPage.intro")}
        </p>
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm font-extrabold text-brand-ink">
            {t("assistantPage.compatible")}
          </p>
          <div className="max-w-sm">
            <AssistantProviders />
          </div>
          <span className="text-xs font-semibold text-ink-2">{t("assistantPage.where")}</span>
        </div>
      </section>
      <McpSettings key={householdId} householdId={householdId} />
      <section aria-labelledby="assistant-examples" className="flex flex-col gap-3">
        <div>
          <h2 id="assistant-examples" className="m-0 text-xl font-extrabold">
            {t("assistantPage.examplesTitle")}
          </h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {t("assistantPage.examplesHint")}
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {SCENARIOS.map((scenario) => (
            <article
              key={scenario.id}
              className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 sm:p-5"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                  <Icon name={scenario.icon} size={20} />
                </span>
                <h3 className="m-0 text-base font-extrabold">{t(scenario.title)}</h3>
              </div>
              <p className="m-0 text-sm font-semibold text-ink-2">{t(scenario.body)}</p>
              {"illustration" in scenario ? (
                <GroceryPhotoExample />
              ) : (
                <>
                  <blockquote className="m-0 mt-auto rounded-xl bg-canvas p-3 text-sm font-bold text-ink">
                    {t(scenario.prompt)}
                  </blockquote>
                  <button
                    type="button"
                    aria-label={t("assistantPage.copyLabel", { title: t(scenario.title) })}
                    onClick={() => void copy(t(scenario.prompt), t("assistantPage.copied"))}
                    className="pressable -my-1 inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg px-2 text-sm font-extrabold text-brand-ink hover:bg-brand-soft"
                  >
                    <Icon name="copy" size={16} />
                    {t("assistantPage.copy")}
                  </button>
                </>
              )}
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
