import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useFoods, useRemembered } from "../../../../data/queries";
import { ShortcutPreview } from "../../../../household/ShortcutPreview";
import { isAppleDevice } from "../../../../pwa/install";
import { AssistantProviders } from "../../../../ui/AssistantProviders";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";
import { learnedCounts } from "../../../../ui/model";

export const Route = createFileRoute("/h/$householdId/_tabs/intelligence")({
  component: IntelligencePage,
});

const MEMORIES = [
  { key: "barcodes", icon: "barcode", tile: "green" },
  { key: "receipts", icon: "receipt", tile: "peach" },
  { key: "places", icon: "box", tile: "blue" },
  { key: "shelfLives", icon: "calendar", tile: "butter" },
] as const;

const EYEBROW =
  "mb-3.5 mt-0 flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.1em] text-brand-ink";

function IntelligencePage() {
  const { householdId } = Route.useParams();
  const { t } = useTranslation();
  const showAppleShortcut = typeof navigator !== "undefined" && isAppleDevice(navigator);
  const remembered = useRemembered(householdId);
  const foods = useFoods(householdId).data;
  // What this household has taught Speis so far. Until it is loaded the cards stay as they are.
  const learned = remembered && foods ? learnedCounts(remembered, foods) : null;
  return (
    <div className="tab-page mx-auto max-w-5xl pb-8">
      <header className="flex items-start gap-2.5 sm:gap-3.5">
        <BackHome householdId={householdId} />
        <div>
          <h1 className="page-title mt-0.5 mb-2.5">{t("intelligence.title")}</h1>
          <p className="m-0 max-w-[600px] text-[13px] leading-relaxed text-ink-2 sm:text-[15px]">
            {t("intelligence.intro")}
          </p>
        </div>
      </header>
      <Link
        to="/h/$householdId/remembers"
        params={{ householdId }}
        className="pressable inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl border border-green-line/30 bg-card px-4 text-sm font-extrabold text-brand-ink no-underline"
      >
        <Icon name="book" size={18} />
        {t("intelligence.remembersCta")}
        <Icon name="chevronRight" size={17} />
      </Link>
      <div className="overflow-hidden rounded-[28px] border border-line bg-card">
        <section
          className="grid grid-cols-1 items-center gap-5 bg-panel p-5 sm:grid-cols-[1.1fr_1fr] sm:gap-9 sm:p-9"
          aria-labelledby="connect-title"
        >
          <div>
            <p className={EYEBROW}>
              <Icon name="sparkle" size={17} />
              {t("intelligence.shareLabel")}
            </p>
            <h2
              id="connect-title"
              className="app-display mt-0 mb-3.5 max-w-[340px] text-[27px] text-brand-ink sm:text-[clamp(2rem,3.5vw,2.7rem)]"
            >
              {t("assistantPromo.cta")}
            </h2>
            <p className="m-0 text-sm leading-relaxed text-ink-2">
              {t("intelligence.assistantBody")}
            </p>
            <div className="my-5 max-w-[330px]">
              <AssistantProviders />
              <p className="mt-2 mb-0 text-xs text-ink-2">{t("assistantPage.compatible")}</p>
            </div>
            <Link
              to="/h/$householdId/assistant"
              params={{ householdId }}
              className="pressable action-primary action-compact w-full sm:w-auto"
            >
              {t("intelligence.assistantCta")}
              <Icon name="chevronRight" size={18} />
            </Link>
          </div>
          <aside
            className="intelligence-notebook relative mx-1 my-0 border border-line bg-card p-4.5 text-ink sm:mx-0 sm:my-2 sm:p-6"
            aria-label={t("assistantPromo.exampleLabel")}
          >
            <div className="flex items-center gap-2.5 border-line border-b border-dashed pb-3 text-xs font-extrabold text-brand-ink sm:pb-4.5">
              <span className="grid size-[43px] place-items-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="pot" size={27} />
              </span>
              <span>{t("intelligence.kitchenNote")}</span>
              <Icon name="leaf" size={24} className="ml-auto" />
            </div>
            <p className="mt-3.5 mb-2.5 text-[11px] font-bold text-ink-2 sm:mt-5">
              {t("assistantPromo.exampleLabel")}
            </p>
            <blockquote className="app-display mt-0 mb-4 text-[clamp(1.5rem,2.5vw,1.9rem)] text-brand-ink sm:mb-6">
              {t("intelligence.examplePrompt")}
            </blockquote>
            <div className="border-line border-t border-dashed pt-3.5 text-[11px] text-ink-2">
              <span>{t("intelligence.sharedContext")}</span>
              <ul className="mt-2 mb-0 flex list-none flex-wrap gap-x-3.5 gap-y-2 p-0 font-extrabold text-ink">
                <li className="flex items-center gap-1.5">
                  <Icon name="box" size={16} />
                  {t("assistantPromo.knowledge.stock")}
                </li>
                <li className="flex items-center gap-1.5">
                  <Icon name="leaf" size={16} />
                  {t("assistantPromo.knowledge.expiring")}
                </li>
                <li className="flex items-center gap-1.5">
                  <Icon name="basket" size={16} />
                  {t("assistantPromo.knowledge.shopping")}
                </li>
              </ul>
            </div>
          </aside>
        </section>
        {showAppleShortcut && (
          <section
            className="grid grid-cols-1 items-center gap-5 border-line border-y px-5.5 py-6 md:grid-cols-[1.1fr_1fr] md:gap-9 sm:p-9"
            aria-labelledby="apple-shortcut-title"
          >
            <div>
              <p className={EYEBROW}>
                <Icon name="camera" size={17} />
                {t("intelligence.appleShortcut.label")}
              </p>
              <h2
                id="apple-shortcut-title"
                className="app-display mt-0 mb-3 max-w-sm text-[27px] sm:text-[32px]"
              >
                {t("intelligence.appleShortcut.title")}
              </h2>
              <p className="m-0 max-w-[600px] text-sm leading-relaxed text-ink-2">
                {t("intelligence.appleShortcut.body")}
              </p>
              <Link
                to="/h/$householdId/settings/$section"
                params={{ householdId, section: "receipt-shortcut" }}
                className="pressable mt-5 inline-flex min-h-[46px] w-full items-center justify-center gap-3 rounded-[13px] bg-brand-soft px-3 text-center [overflow-wrap:anywhere] pointer-hover:bg-panel sm:px-4.5 py-3 text-sm font-extrabold text-brand-ink no-underline sm:w-auto"
              >
                {t("intelligence.appleShortcut.cta")}
                <Icon name="chevronRight" size={18} className="shrink-0" />
              </Link>
            </div>
            <div className="rounded-[20px] bg-canvas p-[12px] sm:p-5">
              <ShortcutPreview />
            </div>
          </section>
        )}
        <section className="px-5.5 pt-6 sm:px-9 sm:pt-7.5" aria-labelledby="memory-title">
          <div>
            <p className={EYEBROW}>
              <Icon name="book" size={17} />
              {t("intelligence.rememberLabel")}
            </p>
            <h2 id="memory-title" className="app-display mt-0 mb-3 text-[27px]">
              {t("remembers.title")}
            </h2>
          </div>
          <p className="m-0 text-sm leading-relaxed text-ink-2">
            {t("intelligence.remembersBody")}
          </p>
          <ul className="my-5.5 grid list-none grid-cols-1 gap-2.5 p-0 sm:grid-cols-2 sm:gap-3.5 min-[900px]:grid-cols-4">
            {MEMORIES.map(({ key, icon, tile }) => (
              <li
                key={key}
                className="flex items-start gap-3 rounded-2xl border border-line bg-canvas p-3.5 sm:block sm:p-4.5"
              >
                <span
                  data-tile={tile}
                  className="grid size-[43px] shrink-0 place-items-center rounded-xl bg-[var(--tb)] text-[var(--tf)] sm:mb-3.5"
                >
                  <Icon name={icon} size={25} />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="mt-0 mb-1 flex items-center justify-between gap-2 text-[15px] font-extrabold">
                    {t(`intelligence.memories.${key}.title`)}
                    {learned && learned[key] > 0 && (
                      <span className="shrink-0 rounded-full bg-chip px-2.5 py-0.5 text-[13px] text-ink-3 tabular-nums">
                        {learned[key]}
                        <span className="sr-only"> {t("intelligence.memories.known")}</span>
                      </span>
                    )}
                  </h3>
                  <p className="m-0 text-xs leading-relaxed text-ink-2">
                    {t(`intelligence.memories.${key}.body`)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <p className="m-0 flex items-center justify-center gap-2.5 border-line border-t py-4.5 text-xs font-bold text-ink-2">
            <Icon name="people" size={19} />
            {t("intelligence.together")}
          </p>
        </section>
      </div>
    </div>
  );
}
