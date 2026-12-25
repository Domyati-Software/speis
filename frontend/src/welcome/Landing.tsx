import { type PointerEvent, useEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import { useTranslation } from "react-i18next";
import { ReceiptStores, STORES, storeLogo } from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { FoodIcon } from "../ui/parts";
import { CheckDemo } from "./CheckDemo";
import { Assistant, RecipeDemo } from "./DinnerDemo";
import { type Scan, useDemoFoods } from "./demoFoods";
import { Effort } from "./Effort";
import { IntelligenceDemo, ReceiptGuide } from "./IntelligenceDemo";
import { KitchenDemo, ShoppingDemo } from "./KitchenDemo";
import { PublicLayout } from "./PublicLayout";
import { Story } from "./Story";
import { MoreSwaps } from "./Swap";
import { useDemoList } from "./useDemoList";
import { lively, useAway, useSeen } from "./useSeen";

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

const stickers = {
  hero: ["tomato", "milk", "cheese", "avocado", "pretzel", "lemon", "egg", "strawberry"],
  cta: ["tomato", "lemon", "milk"],
} as const;

/** Groceries drifting around a headline. In the hero they lean away from a mouse. */
function Stickers({ place }: { place: keyof typeof stickers }) {
  return (
    <div className={`${place}-stickers`} aria-hidden="true">
      {stickers[place].map((name) => (
        <span key={name} className="sticker">
          <span className="sticker-art">
            <FoodIcon name={name} />
          </span>
        </span>
      ))}
    </div>
  );
}

/** A round seal that turns. The headline copy already says what it does. */
function Stamp() {
  const { t } = useTranslation();
  return (
    <div className="hero-stamp">
      <svg className="stamp-art" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r="96" />
        <path id="stamp-ring" d="M100 100m-70 0a70 70 0 1 1 140 0a70 70 0 1 1 -140 0" fill="none" />
        <text>
          <textPath href="#stamp-ring" textLength="432" lengthAdjust="spacing">
            {t("landing.hero.stamp")}
          </textPath>
        </text>
        <text x="100" y="118" textAnchor="middle">
          {t("landing.hero.price")}
        </text>
      </svg>
    </div>
  );
}

/**
 * Lets the hero's stickers lean away from a mouse, each by its own depth, eased here one frame at a
 * time. A variable on the hero would restyle the whole demo and recompute every sticker's
 * animations, and a CSS transition would start anew on each sticker with every move.
 */
function useLean() {
  const lean = useRef({ frame: 0, x: 0, y: 0, toX: 0, toY: 0 });
  useEffect(
    () => () => {
      cancelAnimationFrame(lean.current.frame);
      lean.current.frame = 0;
    },
    [],
  );
  return (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "mouse") return;
    const hero = event.currentTarget;
    const { left, top, width, height } = hero.getBoundingClientRect();
    const now = lean.current;
    now.toX = (event.clientX - left) / width - 0.5;
    now.toY = (event.clientY - top) / height - 0.5;
    if (now.frame || !lively()) return;
    const stickers = [...hero.querySelectorAll<HTMLElement>(".hero-stickers .sticker")].map(
      (sticker) =>
        [sticker, Number(getComputedStyle(sticker).getPropertyValue("--depth"))] as const,
    );
    let last = performance.now();
    const step = (time: number) => {
      // By time, not by frame: the same pace on a 60 Hz and a 120 Hz screen.
      const share = 1 - Math.exp(-Math.min(time - last, 50) / 110);
      last = time;
      const x = now.toX - now.x;
      const y = now.toY - now.y;
      now.x += x * share;
      now.y += y * share;
      for (const [sticker, depth] of stickers) {
        sticker.style.translate = `${(now.x * depth).toFixed(1)}px ${(now.y * depth).toFixed(1)}px`;
      }
      now.frame = Math.abs(x) + Math.abs(y) > 0.004 ? requestAnimationFrame(step) : 0;
    };
    now.frame = requestAnimationFrame(step);
  };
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
  const lean = useLean();
  // The first screen's pictures are lazy so that a launch past the homepage skips them. A visitor
  // gets them just as early through these preloads, see `scripts/build.ts`.
  preload("/market-basket.webp", { as: "image", fetchPriority: "high" });
  for (const store of STORES) preload(storeLogo(store), { as: "image" });
  useSeen(
    main,
    ".store-line, .effort h2, .effort-card, .kitchen-story h2, .story-list, .swap, .site-faq, .site-cta",
  );
  useAway(main, ".pantry-hero, .tapes, .effort-card, .kitchen-story, .site-cta");
  return (
    <PublicLayout path="/">
      <main id="main" ref={main}>
        <section className="pantry-hero" onPointerMove={lean}>
          <div className="site-width hero-copy">
            <Stickers place="hero" />
            <p className="site-kicker">{t("landing.hero.kicker")}</p>
            <h1>
              <span>{t("landing.hero.title")}</span> <em>{t("landing.hero.accent")}</em>
            </h1>
            <p className="hero-sub">{t("landing.hero.subtitle")}</p>
            <div className="hero-actions">
              <StartLink />
              <a href="#journey" id="landing-hero-secondary" className="site-how">
                {t("landing.hero.ctaSecondary")} <Icon name="down" size={19} />
              </a>
            </div>
          </div>
          <div className="hero-stage">
            <Stamp />
            <IntelligenceDemo scan={scan} setScan={setScan} />
            <div className="store-line">
              <span>
                <Icon name="receipt" size={22} />
                {t("landing.hero.stores")}
              </span>
              <ReceiptStores stores={STORES} label={t("landing.hero.stores")} />
            </div>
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
          <Stickers place="cta" />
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
