import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EMAIL_STORES,
  PHOTO_STORES,
  RECEIPT_STORES,
  ReceiptStores,
  STORES,
} from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { shortNames } from "../ui/model";
import { Tile, useLanguage } from "../ui/parts";
import { PublicLayout } from "./PublicLayout";
import { localizedPath } from "./publicPaths";

const pantryItems = [
  ["tomato", "red", 1],
  ["leafy-green", "green", 2],
  ["milk", "blue", 3],
] as const;

const steps = [
  ["receipt", 1],
  ["soon", 2],
  ["basket", 3],
] as const;

const receiptMethods = [
  ["camera", "ocr", PHOTO_STORES],
  ["receipt", "pdf", RECEIPT_STORES],
  ["mail", "mail", EMAIL_STORES],
] as const;

const shoppingItems = [
  ["milk", "blue", 1],
  ["bread-loaf", "cream", 2],
  ["sprout", "green", 3],
] as const;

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

function PantryPreview() {
  const ready = useHydrated();
  const [stocked, setStocked] = useState(false);
  return (
    <div className="pantry-art">
      <img
        src="/landing/market-bag-640.webp"
        srcSet="/landing/market-bag-320.webp 320w, /landing/market-bag-640.webp 640w, /landing/market-bag-1024.webp 1024w"
        sizes="(max-width: 600px) 72vw, (max-width: 767px) 430px, (max-width: 1340px) 35vw, 470px"
        alt=""
        fetchPriority="high"
        width="640"
        height="640"
      />
      <svg className="pantry-marks" viewBox="0 0 560 480" aria-hidden="true">
        <path
          d="M41 70q-1 26-21 29 20 1 21 29 3-27 21-29-18-3-21-29M72 55q0 12-10 14 10 1 10 15 1-13 11-15-10-2-11-14M539 296q-1 22-18 25 17 1 18 24 2-23 18-24-16-3-18-25"
          fill="currentColor"
        />
        <path
          d="M518 164l22-22m-12 42 29-8m-31 28 18 4"
          stroke="var(--accent)"
          strokeWidth="5"
          strokeLinecap="round"
        />
      </svg>
      <SampleNote
        stocked={stocked}
        onToggle={ready ? () => setStocked((value) => !value) : undefined}
      />
    </div>
  );
}

export function SampleNote({ stocked, onToggle }: { stocked: boolean; onToggle?: () => void }) {
  const { t } = useTranslation();
  return (
    <aside className="pantry-note" aria-labelledby="sample-title">
      <div className="flex items-center gap-2">
        <Icon name={stocked ? "bell" : "receipt"} size={18} />
        <strong id="sample-title">
          {t(stocked ? "landing.hero.previewTitle" : "landing.hero.sampleTitle")}
        </strong>
        <span className="note-count">{pantryItems.length}</span>
      </div>
      <ul id="sample-items" className={stocked ? "sample-stock" : "sample-lines"}>
        {pantryItems.map(([icon, tile, n]) => {
          if (!stocked) return <li key={icon}>1 × {t(`landing.hero.sampleLine${n}`)}</li>;
          const name = t(`landing.hero.previewItem${n}`);
          return (
            <li key={icon}>
              <Tile icon={icon} tile={tile} size="sm" short={shortNames(name)} />
              {name}
              <span className="expiry-label">{t(`landing.hero.previewItem${n}Meta`)}</span>
            </li>
          );
        })}
      </ul>
      <span role="status" aria-atomic="true" className={onToggle ? "sr-only" : "sample-result"}>
        {(!onToggle || stocked) && t("landing.hero.sampleResult")}
      </span>
      {onToggle && (
        <button type="button" aria-controls="sample-items" onClick={onToggle}>
          {t(stocked ? "landing.hero.sampleReset" : "landing.hero.sampleRead")}
        </button>
      )}
    </aside>
  );
}

function ReceiptGuide() {
  const { t } = useTranslation();
  return (
    <section className="site-band" id="ereceipts">
      <div className="site-width site-pair">
        <div className="receipt-scene" id="ocr" aria-hidden="true">
          <div className="paper">
            <strong>
              <Icon name="scan" size={21} />
              {t("landing.ocr.mockHeader")}
            </strong>
            {([1, 2, 3] as const).map((n) => (
              <div key={n}>
                <span>{t(`landing.ocr.mockLine${n}`)}</span>
                {t(`landing.ocr.mockFood${n}`)}
                <Icon name="check" size={18} />
              </div>
            ))}
            <div className="paper-code" />
          </div>
        </div>
        <div>
          <h2>{t("landing.ocr.title")}</h2>
          <p>{t("landing.ocr.body")}</p>
          {receiptMethods.map(([icon, key, stores]) => (
            <details key={key} className="receipt-method" name="receipts" open={key === "ocr"}>
              <summary>
                <Icon name={icon} size={22} />
                {t(`landing.ereceipts.${key}Title`)}
                <Icon name="plus" className="ml-auto" />
              </summary>
              <p>{t(`landing.ereceipts.${key}Body`)}</p>
              <ReceiptStores stores={stores} label={t("landing.ereceipts.storesLabel")} />
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Shopping() {
  const { t } = useTranslation();
  return (
    <section id="shopping" className="site-width site-pair">
      <div>
        <h2>{t("landing.shopping.title")}</h2>
        <p>{t("landing.shopping.body")}</p>
        <h3>{t("landing.shopping.liveTitle")}</h3>
        <p>{t("landing.shopping.liveBody")}</p>
      </div>
      <div className="shopping-scene">
        <div className="shopping-preview">
          <strong>
            <span />
            {t("landing.shopping.mockStatus")}
          </strong>
          <ul aria-labelledby="shopping-demo">
            {shoppingItems.map(([icon, tile, n]) => {
              const name = t(`landing.shopping.mockItem${n}`);
              const byMaya = n === 1;
              return (
                <li key={icon}>
                  <label>
                    <Tile icon={icon} tile={tile} size="md" short={shortNames(name)} />
                    <span>
                      <b>{name}</b>
                      <span className="unpacked">
                        {t(n === 3 ? "landing.shopping.mockClaim3" : "landing.shopping.mockClaim2")}
                      </span>
                      <span className="packed">
                        {t(byMaya ? "landing.shopping.mockClaim1" : "landing.shopping.packed")}
                      </span>
                    </span>
                    <input type="checkbox" defaultChecked={byMaya} aria-label={name} />
                  </label>
                </li>
              );
            })}
          </ul>
          <small id="shopping-demo">{t("landing.shopping.demo")}</small>
        </div>
        <div className="shopping-aware-note">
          <Icon name="fridgeCheck" size={24} className="shrink-0" />
          <div>
            <strong>{t("landing.shopping.mockAtHome")}</strong>
            <span>{t("landing.shopping.mockSaved")}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Assistant() {
  const { t } = useTranslation();
  return (
    <section className="site-band" id="assistant">
      <div className="site-width site-pair">
        <div className="assistant-scene" aria-hidden="true">
          <div className="assistant-chat">
            <div className="assistant-chat-head">
              <Icon name="sparkle" size={18} />
              <strong>{t("landing.assistant.mockClient")}</strong>
              <span className="assistant-pill">{t("landing.assistant.mockConnected")}</span>
            </div>
            <div className="assistant-bubble assistant-user">
              {t("landing.assistant.mockQuestion")}
            </div>
            <div className="assistant-bubble assistant-reply">
              {t("landing.assistant.mockAnswer")}
            </div>
            <div className="assistant-action">
              <Icon name="check" size={16} className="shrink-0" />
              <span>{t("landing.assistant.mockAction")}</span>
            </div>
          </div>
        </div>
        <div>
          <span className="assistant-badge">
            <Icon name="sparkle" size={15} />
            {t("landing.assistant.badge")}
          </span>
          <h2>{t("landing.assistant.title")}</h2>
          <p>{t("landing.assistant.body")}</p>
          <ul className="assistant-points">
            {([1, 2, 3] as const).map((n) => (
              <li key={n}>
                <Icon name="check" size={18} className="shrink-0" />
                <span>{t(`landing.assistant.point${n}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Privacy() {
  const { t } = useTranslation();
  const language = useLanguage();
  return (
    <section className="site-band site-privacy" aria-labelledby="privacy-title">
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
  const { t } = useTranslation();
  return (
    <PublicLayout path="/">
      <main id="main">
        <section className="site-width pantry-hero">
          <div>
            <h1>
              {t("landing.hero.title")}{" "}
              <em>
                {t("landing.hero.accent")}
                <svg aria-hidden="true" viewBox="0 0 300 18" preserveAspectRatio="none">
                  <path fill="currentColor" d="M1 14C54 2 203 -6 296 10q8 4 0 5C202 5 76 9 5 18Z" />
                </svg>
              </em>
            </h1>
            <p>{t("landing.hero.subtitle")}</p>
            <div className="hero-actions">
              <StartLink />
              <a href="#problem" id="landing-hero-secondary" className="site-how">
                {t("landing.hero.ctaSecondary")} <Icon name="down" size={19} />
              </a>
            </div>
          </div>
          <PantryPreview />
        </section>
        <div className="store-line">
          <span>
            <Icon name="receipt" size={22} />
            {t("landing.hero.stores")}
          </span>
          <ReceiptStores stores={STORES} label={t("landing.hero.stores")} />
        </div>
        <section id="problem" className="site-width how-it-works">
          <h2>{t("landing.problem.title")}</h2>
          <div>
            {steps.map(([icon, n]) => (
              <article key={icon}>
                <img src={`/landing/${icon}.svg`} alt="" loading="lazy" width="120" height="104" />
                <h3>{t(`landing.problem.card${n}Title`)}</h3>
                <p>{t(`landing.problem.card${n}Body`)}</p>
              </article>
            ))}
          </div>
        </section>
        <ReceiptGuide />
        <Shopping />
        <Assistant />
        <Privacy />
        <section className="site-width site-cta">
          <div>
            <h2>{t("landing.cta.title")}</h2>
            <p>{t("landing.cta.body")}</p>
          </div>
          <StartLink bottom />
        </section>
      </main>
    </PublicLayout>
  );
}
