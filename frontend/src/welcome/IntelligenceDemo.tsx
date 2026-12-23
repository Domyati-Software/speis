import { useHydrated } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EMAIL_STORES,
  PHOTO_STORES,
  RECEIPT_STORES,
  ReceiptStores,
  storeList,
} from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { shortNames } from "../ui/model";
import { FoodIcon, Tile, useLanguage } from "../ui/parts";
import { choices, products, type Receipt, type Scan } from "./demoFoods";

function LearnedDate({ before, after }: { before: number; after: number }) {
  const { t } = useTranslation();
  return (
    <span className="learned-date">
      <s>{t("badge.days", { count: before })}</s>
      <Icon name="down" className="-rotate-90" size={17} />
      <strong>{t("landing.demo.estimate", { days: after })}</strong>
    </span>
  );
}

const price = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2 });

function SampleReceipt({ scan, receipt }: { scan: Scan; receipt: Receipt }) {
  const { t } = useTranslation();
  const ready = useHydrated();
  const [stocked, setStocked] = useState(false);
  const lines = scan?.days ? receipt : receipt.filter(({ id }) => id !== "spinach");
  const total = lines.reduce((sum, { id }) => sum + products[id].cents, 0);
  return (
    <aside className="pantry-slip" aria-labelledby="sample-title">
      <strong id="sample-title">
        <Icon name={stocked ? "fridgeCheck" : "receipt"} size={18} />
        {t(stocked ? "landing.kitchen.fridge" : "landing.hero.sampleTitle")}
      </strong>
      <ul id="sample-items" className={stocked ? "sample-stock" : "sample-lines"}>
        {lines.map(({ id, line, name, icon, tile, tone, remaining }) => (
          <li key={id}>
            {stocked ? (
              <>
                <Tile icon={icon} tile={tile} size="sm" short={shortNames(name)} />
                {name}
                <span className="expiry-label" data-tone={tone}>
                  {remaining}
                </span>
              </>
            ) : (
              <>
                <code
                  className={
                    "dates" in products[id] && (!scan || scan.product === id)
                      ? "receipt-highlight"
                      : undefined
                  }
                >
                  {line}
                </code>
                <span>{price.format(products[id].cents / 100)}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="flex justify-between">
        <span>{t("landing.demo.total")}</span>
        {price.format(total / 100)} €
      </div>
      <span role="status" aria-atomic="true" className={ready ? "sr-only" : "sample-result"}>
        {(!ready || stocked) && t("landing.hero.sampleResult", { count: lines.length })}
      </span>
      {ready && (
        <button
          type="button"
          aria-controls="sample-items"
          onClick={() => setStocked((value) => !value)}
        >
          {t(stocked ? "landing.hero.sampleReset" : "landing.hero.sampleRead")}
        </button>
      )}
    </aside>
  );
}

export function IntelligenceDemo({
  receipt,
  scan,
  setScan,
}: {
  receipt: Receipt;
  scan: Scan;
  setScan: (scan: Scan) => void;
}) {
  const { t } = useTranslation();
  const prompt = useRef<HTMLDivElement>(null);
  const step = !scan ? 1 : scan.days ? 3 : 2;

  function show(next: Scan) {
    // The choice buttons are replaced at each step. Tab starts at the new choices.
    prompt.current?.focus({ preventScroll: true });
    setScan(next);
  }

  return (
    <div className="pantry-art" data-learned={!!scan?.days}>
      <img src="/market-basket.webp" alt="" fetchPriority="high" width="840" height="560" />
      <aside className="intelligence-demo" aria-label={t("login.scan")}>
        <div className="demo-header">
          <h2>
            <Icon name="sparkle" size={26} />
            {t("intelligence.title")}
          </h2>
          <span>{t("landing.demo.step", { step })}</span>
        </div>
        <div
          className="demo-prompt"
          ref={prompt}
          tabIndex={-1}
          aria-live="polite"
          aria-atomic="true"
        >
          {!scan ? (
            <h3>{t("landing.demo.confirm")}</h3>
          ) : !scan.days ? (
            <>
              <div className="demo-line">
                <FoodIcon name={products[scan.product].icon} />
                {t(`landing.demo.${scan.product}`)}
                <small>
                  {t("landing.demo.defaultEstimate", { days: products[scan.product].estimate })}
                </small>
              </div>
              <h3>{t("landing.demo.dateQuestion")}</h3>
            </>
          ) : (
            <>
              <div className="demo-line">
                <Icon name="people" />
                {t("landing.demo.nextReceipt")}
                <code className="receipt-highlight">{t(`landing.demo.${scan.product}Line`)}</code>
              </div>
              <div className="demo-match">
                <FoodIcon name={products[scan.product].icon} />
                <div>
                  <strong>{t(`landing.demo.${scan.product}`)}</strong>
                  <LearnedDate before={products[scan.product].estimate} after={scan.days} />
                </div>
                <Icon name="check" size={24} />
              </div>
              <span className="demo-result">
                <Icon name="sparkle" size={17} /> {t("landing.demo.matched")}
              </span>
            </>
          )}
        </div>
        {!scan ? (
          <div className="demo-products">
            {choices.map((product) => (
              <button type="button" key={product} onClick={() => show({ product, days: null })}>
                <code className="receipt-highlight">{t(`landing.demo.${product}Line`)}</code>
                <Icon name="down" size={19} className="-rotate-90" />
                <FoodIcon name={products[product].icon} />
                {t(`landing.demo.${product}`)}
                <Icon name="chevronRight" size={18} />
              </button>
            ))}
          </div>
        ) : !scan.days ? (
          <div className="demo-choices">
            {products[scan.product].dates.map((days) => (
              <button type="button" key={days} onClick={() => show({ ...scan, days })}>
                <Icon name="calendar" size={24} />
                {t("landing.demo.inDays", { days })}
                <Icon name="chevronRight" size={18} />
              </button>
            ))}
          </div>
        ) : (
          <div className="demo-actions">
            <a className="demo-view" href="#journey">
              {t("landing.demo.continue")} <Icon name="down" size={17} />
            </a>
            <button type="button" className="demo-replay" onClick={() => show(null)}>
              <Icon name="undo" size={17} />
              {t("login.replayScan")}
            </button>
          </div>
        )}
      </aside>
      <SampleReceipt scan={scan} receipt={receipt} />
    </div>
  );
}

const receiptMethods = [
  ["camera", "ocr", PHOTO_STORES],
  ["receipt", "pdf", RECEIPT_STORES],
  ["mail", "mail", EMAIL_STORES],
] as const;

export function ReceiptGuide({ receipt }: { receipt: Receipt }) {
  const { t } = useTranslation();
  const language = useLanguage();
  return (
    <li className="story-step" id="ereceipts">
      <div className="story-copy">
        <span className="feature-label">
          <Icon name="scan" />
          {t("landing.ocr.when")}
        </span>
        <h3>{t("landing.ocr.title")}</h3>
        <p>{t("landing.ocr.body")}</p>
        {receiptMethods.map(([icon, key, stores]) => (
          <details key={key} className="receipt-method" name="receipts">
            <summary>
              <Icon name={icon} />
              {t(`landing.ereceipts.${key}Title`)}
              <Icon name="plus" className="ml-auto" />
            </summary>
            <p id={`receipt-${key}`}>
              {t(`landing.ereceipts.${key}Body`, {
                stores: storeList(
                  language,
                  stores.map((store) => store.name),
                ),
              })}
            </p>
            <ReceiptStores stores={stores} label={t("landing.ereceipts.storesLabel")} />
          </details>
        ))}
      </div>
      <div className="receipt-scene" id="ocr">
        <div className="paper">
          <strong>{t("landing.ocr.label")}</strong>
          {receipt.map(({ id, line, matched }) => (
            <div key={id}>
              <span className={matched ? "receipt-highlight" : undefined}>{line}</span>
            </div>
          ))}
          <div className="paper-code" />
        </div>
        <svg
          className="receipt-arrow"
          viewBox="0 0 170 120"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8 32C59 -5 102 25 86 53C71 77 41 36 90 34C128 32 146 59 141 103M124 84L141 106L161 87" />
        </svg>
        <div className="receipt-result">
          <strong>
            <Icon name="scan" />
            {t("landing.ocr.mockHeader", { count: receipt.length })}
          </strong>
          <ul>
            {receipt.map(({ id, icon, tile, name, days, matched, estimate }) => (
              <li key={id} className={matched ? "remembered" : undefined}>
                <Tile icon={icon} tile={tile} size="md" short={shortNames(name)} />
                <div>
                  {name}
                  {matched ? (
                    <>
                      <LearnedDate before={estimate} after={days} />
                      <small>
                        <Icon name="sparkle" size={15} />
                        {t("landing.ocr.fromDates")}
                      </small>
                    </>
                  ) : (
                    <small>{t("landing.ocr.fridgeEstimate", { days })}</small>
                  )}
                </div>
                <Icon name="check" size={18} className="ml-auto" />
              </li>
            ))}
          </ul>
          <a className="demo-view" href="#problem">
            {t("landing.ocr.viewStock")}
            <Icon name="down" size={18} />
          </a>
        </div>
      </div>
    </li>
  );
}
