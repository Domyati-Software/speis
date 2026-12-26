import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptStores, STORES } from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { CheckDemo } from "./CheckDemo";
import { Assistant, RecipeDemo } from "./DinnerDemo";
import { type Scan, useDemoFoods } from "./demoFoods";
import { Effort } from "./Effort";
import { Hero } from "./Hero";
import { IntelligenceDemo, ReceiptGuide } from "./IntelligenceDemo";
import { KitchenDemo, ShoppingDemo } from "./KitchenDemo";
import { PublicLayout } from "./PublicLayout";
import { Story } from "./Story";
import { MoreSwaps } from "./Swap";
import { useDemoList } from "./useDemoList";
import { useAway, useSeen } from "./useSeen";

import "./illustrations.css";
import "./Landing.css";
import "./Story.css";
import "./Swap.css";
import "./Hero.css";
import "./IntelligenceDemo.css";
import "./KitchenDemo.css";
import "./DinnerDemo.css";
import "./CheckDemo.css";
import "./Motion.css";

function StartLink({ bottom = false }: { bottom?: boolean }) {
  const { t } = useTranslation();
  return (
    <a
      className="site-start pressable"
      href="/login"
      id={bottom ? "landing-bottom-cta" : "landing-hero-cta"}
    >
      {t(bottom ? "landing.cta.button" : "landing.hero.ctaPrimary")}
      <span className="start-arrow">
        <Icon name="down" className="-rotate-90" />
      </span>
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

export function Landing() {
  const [scan, setScan] = useState<Scan>(null);
  const { receipt, milkTimeLeft, ingredients } = useDemoFoods(scan);
  const { list, pack, toggleMilk, toggleParmesan, question, ask } = useDemoList();
  const { t } = useTranslation();
  const main = useRef<HTMLElement>(null);
  useSeen(
    main,
    ".store-line, .effort h2, .effort-card, .kitchen-story h2, .story-list, .swap, .site-faq, .site-cta",
  );
  useAway(main, ".pantry-hero, .hero-stage, .effort-card, .kitchen-story, .site-cta");
  return (
    <PublicLayout path="/">
      <main id="main" ref={main}>
        <Hero>
          <StartLink />
        </Hero>
        <section className="hero-stage">
          <IntelligenceDemo scan={scan} setScan={setScan} />
          <div className="store-line">
            <span>
              <Icon name="receipt" size={22} />
              {t("landing.hero.stores")}
            </span>
            <ReceiptStores stores={STORES} label={t("landing.hero.stores")} />
          </div>
        </section>
        <Effort />
        <section className="site-width kitchen-story" id="journey" aria-labelledby="why">
          <h2 id="why">
            {t("landing.journey.title")} <em>{t("landing.journey.accent")}</em>
          </h2>
          <Story>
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
            <CheckDemo />
          </Story>
          <MoreSwaps />
        </section>
        <Questions />
        <section className="site-cta">
          <div className="site-width">
            <div>
              <h2>
                {t("landing.cta.title")} <em>{t("landing.cta.accent")}</em>
              </h2>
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
