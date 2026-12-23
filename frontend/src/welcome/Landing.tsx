import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptStores, STORES } from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { useLanguage } from "../ui/parts";
import { Assistant, RecipeDemo } from "./DinnerDemo";
import { type Scan, useDemoFoods } from "./demoFoods";
import { IntelligenceDemo, ReceiptGuide } from "./IntelligenceDemo";
import { KitchenDemo, ShoppingDemo } from "./KitchenDemo";
import { PublicLayout } from "./PublicLayout";
import { localizedPath } from "./publicPaths";
import { useDemoList } from "./useDemoList";

import "./illustrations.css";
import "./IntelligenceDemo.css";
import "./KitchenDemo.css";
import "./DinnerDemo.css";

function StartLink({ bottom = false }: { bottom?: boolean }) {
  const { t } = useTranslation();
  return (
    <a
      className="site-start pressable"
      href="/login"
      id={bottom ? "landing-bottom-cta" : "landing-hero-cta"}
    >
      {t(bottom ? "landing.cta.button" : "landing.hero.ctaPrimary")}
      <Icon name="down" className="-rotate-90" />
    </a>
  );
}

function Questions() {
  const { t } = useTranslation();
  return (
    <section id="faq" className="site-width site-faq">
      <h2>{t("landing.faq.title")}</h2>
      {(
        ["household", "match", "manual", "dates", "waste", "shop", "install", "offline"] as const
      ).map((key) => (
        <details key={key}>
          <summary>
            {t(`landing.faq.${key}Question`)} <Icon name="plus" />
          </summary>
          <p>{t(`landing.faq.${key}Answer`)}</p>
        </details>
      ))}
    </section>
  );
}

function Privacy() {
  const { t } = useTranslation();
  const language = useLanguage();
  return (
    <section className="site-privacy" aria-labelledby="privacy-title">
      <div className="site-width">
        <div>
          <h2 id="privacy-title">{t("landing.trust.title")}</h2>
          <a className="site-privacy-link" href={localizedPath("/datenschutz", language)}>
            {t("landing.trust.link")}
          </a>
        </div>
        <dl>
          {(["photos", "iphone", "cookies", "account"] as const).map((key) => (
            <div key={key}>
              <dt>{t(`landing.trust.${key}`)}</dt>
              <dd>{t(`landing.trust.${key}Body`)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export function Landing() {
  const [scan, setScan] = useState<Scan>(null);
  const { sample, receipt, milkTimeLeft, ingredients } = useDemoFoods(scan);
  const { list, pack, toggleMilk, toggleParmesan, question, ask } = useDemoList();
  const { t } = useTranslation();
  return (
    <PublicLayout path="/">
      <main id="main">
        <section className="pantry-hero">
          <div className="site-width">
            <h1>
              {t("landing.hero.title")} <em>{t("landing.hero.accent")}</em>
            </h1>
            <p>{t("landing.hero.subtitle")}</p>
            <div className="hero-actions">
              <StartLink />
              <a href="#journey" id="landing-hero-secondary" className="site-how">
                {t("landing.hero.ctaSecondary")} <Icon name="down" size={19} />
              </a>
            </div>
          </div>
          <IntelligenceDemo receipt={sample} scan={scan} setScan={setScan} />
        </section>
        <div className="store-line">
          <span>
            <Icon name="receipt" size={22} />
            {t("landing.hero.stores")}
          </span>
          <ReceiptStores stores={STORES} label={t("landing.hero.stores")} />
        </div>
        <section className="site-width kitchen-story" id="journey" aria-labelledby="why">
          <h2 id="why">
            {t("landing.journey.title")} <em>{t("landing.journey.accent")}</em>
          </h2>
          <ol>
            <ReceiptGuide receipt={receipt} />
            <KitchenDemo receipt={receipt} milk={list.milk} toggleMilk={toggleMilk} />
            <ShoppingDemo items={list} pack={pack} />
            <Assistant
              active={question}
              ask={ask}
              milk={list.milk}
              parmesan={list.parmesan}
              milkTimeLeft={milkTimeLeft}
              ingredients={ingredients}
            />
            <RecipeDemo
              ingredients={ingredients}
              listed={!!list.parmesan}
              toggleParmesan={toggleParmesan}
            />
          </ol>
        </section>
        <Questions />
        <Privacy />
        <section className="site-cta">
          <div className="site-width">
            <div>
              <h2>{t("landing.cta.title")}</h2>
              <p>{t("landing.cta.body")}</p>
              <StartLink bottom />
            </div>
            <img
              src="/landing/market-bag-320.webp"
              srcSet="/landing/market-bag-320.webp 320w, /landing/market-bag-640.webp 640w, /landing/market-bag-1024.webp 1024w"
              sizes="(max-width: 767px) 180px, 320px"
              alt=""
              width="320"
              height="320"
              loading="lazy"
            />
          </div>
        </section>
      </main>
    </PublicLayout>
  );
}
