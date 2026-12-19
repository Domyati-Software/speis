import { createFileRoute, Link } from "@tanstack/react-router";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { useCopy } from "../../../../household/parts";
import { AssistantProviders } from "../../../../ui/AssistantProviders";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon, type IconName } from "../../../../ui/Icon";
import { FoodIcon } from "../../../../ui/parts";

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
    id: "purchasePhoto",
    icon: "camera",
    title: "assistantPage.purchasePhoto.title",
    body: "assistantPage.purchasePhoto.body",
    illustration: "purchasePhoto",
  },
  {
    id: "used",
    icon: "check",
    title: "assistantPage.used.title",
    body: "assistantPage.used.body",
    prompt: "assistantPage.used.prompt",
  },
] as const satisfies readonly Scenario[];

function GroceryPhotoExample() {
  const { t } = useTranslation();
  return (
    <div
      role="img"
      aria-label={t("assistantPage.purchasePhoto.illustrationLabel")}
      className="mt-auto rounded-xl bg-canvas px-3 py-2"
    >
      <div className="relative mx-auto aspect-[5/3] w-full max-w-[300px]">
        <svg aria-hidden="true" viewBox="0 0 300 180" className="absolute inset-0 size-full">
          <ellipse cx="150" cy="166" rx="103" ry="9" fill="currentColor" opacity="0.08" />
          <path d="M94 110V64C94 8 206 8 206 64V110" fill="none" stroke="#a56b36" strokeWidth="9" />
          <path d="M48 106Q150 90 252 106L236 160H64Z" fill="#bd8549" />
        </svg>
        {(
          [
            { name: "milk", position: "left-[18%] top-[15%] -rotate-12" },
            { name: "bread-loaf", position: "left-[49%] top-[12%] rotate-12" },
            { name: "banana", position: "left-[33%] top-[22%] -rotate-12" },
            { name: "yogurt", position: "left-[62%] top-[29%] rotate-6" },
            { name: "tomato", position: "left-[22%] top-[38%] -rotate-6" },
            { name: "apple", position: "left-[45%] top-[38%] rotate-6" },
          ] as const
        ).map(({ name, position }) => (
          <span
            key={name}
            className={`absolute flex aspect-square w-[25%] items-center justify-center ${position}`}
          >
            <FoodIcon name={name} />
          </span>
        ))}
        <svg
          aria-hidden="true"
          viewBox="0 0 300 180"
          className="absolute inset-0 size-full"
          stroke="#80532f"
          strokeWidth="2.5"
          strokeLinejoin="round"
        >
          <path d="M48 110Q150 123 252 110L237 159Q150 176 63 159Z" fill="#dfad68" />
          <path
            d="M58 129Q150 143 242 129M61 145Q150 160 239 145M81 116L91 165M114 119L119 169M150 120V171M186 119L181 169M219 116L209 165"
            fill="none"
            stroke="#bc874a"
          />
          <path
            d="M47 108Q150 122 253 108"
            fill="none"
            stroke="#80532f"
            strokeWidth="9"
            strokeLinecap="round"
          />
          <path
            d="M47 107Q150 121 253 107"
            fill="none"
            stroke="#efc58a"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
}

function SetupLink({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/h/$householdId/settings/$section"
      params={{ householdId, section: "mcp" }}
      className="pressable inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#1f4d36] px-5 py-2 text-sm font-extrabold text-[#fffdf5] no-underline"
    >
      {t("assistantPage.setup")}
      <Icon name="chevronRight" size={18} />
    </Link>
  );
}

function AssistantPage() {
  const { householdId } = Route.useParams();
  const { t } = useTranslation();
  const copy = useCopy();
  return (
    <div className="tab-page mx-auto max-w-4xl">
      <Link
        to="/h/$householdId/intelligence"
        params={{ householdId }}
        className="inline-flex min-h-11 items-center gap-1 self-start text-sm font-bold text-brand-ink hover:underline"
      >
        <Icon name="chevronRight" size={14} className="rotate-180" />
        {t("intelligence.title")}
      </Link>
      <div className="flex items-center gap-2.5">
        <BackHome householdId={householdId} />
        <h1 className="m-0 text-2xl font-extrabold">{t("assistantPromo.cta")}</h1>
      </div>
      <section className="flex flex-col gap-4 rounded-3xl border border-brand-ink/50 bg-[#faf6e9] p-5 dark:bg-card sm:p-7">
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-[#1f4d36] px-3 py-1 text-xs font-extrabold text-[#fffdf5]">
          <Icon name="sparkle" size={15} className="text-[#e4c47f]" />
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
        </div>
        <div className="flex flex-col gap-2 sm:items-start">
          <SetupLink householdId={householdId} />
          <span className="text-xs font-semibold text-ink-2">{t("assistantPage.where")}</span>
        </div>
      </section>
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
