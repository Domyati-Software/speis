import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AssistantProviders } from "../../../../ui/AssistantProviders";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";
import "../../../../ui/intelligence.css";

export const Route = createFileRoute("/h/$householdId/_tabs/intelligence")({
  component: IntelligencePage,
});

const MEMORIES = [
  { key: "barcodes", icon: "barcode", tile: "green" },
  { key: "receipts", icon: "receipt", tile: "peach" },
  { key: "places", icon: "box", tile: "blue" },
  { key: "shelfLives", icon: "calendar", tile: "butter" },
] as const;

function IntelligencePage() {
  const { householdId } = Route.useParams();
  const { t } = useTranslation();
  return (
    <div className="tab-page intelligence-page mx-auto max-w-5xl">
      <header className="intelligence-heading">
        <BackHome householdId={householdId} />
        <div>
          <h1 className="app-display">{t("intelligence.title")}</h1>
          <p>{t("intelligence.intro")}</p>
        </div>
      </header>
      <div className="intelligence-hub">
        <section className="intelligence-connect" aria-labelledby="connect-title">
          <div>
            <p className="intelligence-eyebrow">
              <Icon name="sparkle" size={17} />
              {t("intelligence.shareLabel")}
            </p>
            <h2 id="connect-title" className="app-display">
              {t("assistantPromo.cta")}
            </h2>
            <p className="intelligence-body">{t("intelligence.assistantBody")}</p>
            <div className="intelligence-providers">
              <AssistantProviders />
              <p>{t("assistantPage.compatible")}</p>
            </div>
            <Link
              to="/h/$householdId/assistant"
              params={{ householdId }}
              className="pressable intelligence-primary"
            >
              {t("intelligence.assistantCta")}
              <Icon name="chevronRight" size={18} />
            </Link>
          </div>
          <aside className="intelligence-notebook" aria-label={t("assistantPromo.exampleLabel")}>
            <div className="intelligence-note-top">
              <span className="intelligence-note-stamp">
                <Icon name="pot" size={27} />
              </span>
              <span>{t("intelligence.kitchenNote")}</span>
              <Icon name="leaf" size={24} />
            </div>
            <p className="intelligence-note-label">{t("assistantPromo.exampleLabel")}</p>
            <blockquote className="app-display">{t("intelligence.examplePrompt")}</blockquote>
            <div className="intelligence-note-source">
              <span>{t("intelligence.sharedContext")}</span>
              <ul>
                <li>
                  <Icon name="box" size={16} />
                  {t("assistantPromo.knowledge.stock")}
                </li>
                <li>
                  <Icon name="leaf" size={16} />
                  {t("assistantPromo.knowledge.expiring")}
                </li>
                <li>
                  <Icon name="basket" size={16} />
                  {t("assistantPromo.knowledge.shopping")}
                </li>
              </ul>
            </div>
          </aside>
        </section>
        <section className="intelligence-memory" aria-labelledby="memory-title">
          <div className="intelligence-memory-heading">
            <div>
              <p className="intelligence-eyebrow">
                <Icon name="book" size={17} />
                {t("intelligence.rememberLabel")}
              </p>
              <h2 id="memory-title" className="app-display">
                {t("remembers.title")}
              </h2>
            </div>
            <Link
              to="/h/$householdId/remembers"
              params={{ householdId }}
              className="intelligence-memory-link"
            >
              {t("intelligence.remembersCta")}
              <Icon name="chevronRight" size={17} />
            </Link>
          </div>
          <p className="intelligence-body">{t("intelligence.remembersBody")}</p>
          <ul className="intelligence-memory-list">
            {MEMORIES.map(({ key, icon, tile }) => (
              <li key={key}>
                <span className="intelligence-memory-icon" data-tile={tile}>
                  <Icon name={icon} size={25} />
                </span>
                <div>
                  <h3>{t(`intelligence.memories.${key}.title`)}</h3>
                  <p>{t(`intelligence.memories.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ul>
          <p className="intelligence-together">
            <Icon name="people" size={19} />
            {t("intelligence.together")}
          </p>
        </section>
      </div>
    </div>
  );
}
