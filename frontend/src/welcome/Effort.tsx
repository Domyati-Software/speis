import { type CSSProperties, Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { FoodIcon } from "../ui/parts";
import { useCountUp } from "./useSeen";

import "./Effort.css";

/** One weekly shop: each pack is a barcode in a barcode app and a line on the receipt in Speis. */
const SHOP = [
  "milk",
  "egg",
  "tomato",
  "leafy-green",
  "pasta",
  "cheese",
  "cream-cheese",
  "bread-loaf",
  "yogurt",
  "apple",
  "banana",
  "carrot",
  "cucumber",
  "onion",
  "potato",
  "lemon",
  "avocado",
  "mozzarella",
  "pesto",
  "coffee",
  "chocolate-bar",
  "pretzel",
  "strawberry",
] as const;

const tapes = [
  ["lemon", ["typing", "barcodes", "dates", "twice"]],
  ["forest", ["photo", "pdf", "mail", "done"]],
] as const;

/** Two crossing banners. The section below says the same in sentences, so readers skip them. */
function Tapes() {
  const { t } = useTranslation();
  return (
    <div className="tapes" aria-hidden="true">
      {tapes.map(([tone, words]) => (
        <div key={tone} className={`tape tape-${tone}`}>
          <div>
            {[0, 1, 2, 3].map((copy) => (
              <span key={copy}>
                {words.map((word) => (
                  <Fragment key={word}>
                    {t(`landing.tape.${word}`)}
                    <Icon name="sparkle" size={22} />
                  </Fragment>
                ))}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const swaps = [
  ["learn", "people"],
  ["mail", "mail"],
  ["stores", "receipt"],
  ["dates", "calendar"],
  ["restock", "basket"],
] as const;

const step = (n: number) => ({ "--n": n }) as CSSProperties;

function ScanTotal({ count, label }: { count: number; label: string }) {
  const [ref, scans] = useCountUp<HTMLParagraphElement>(count);
  return (
    <p className="effort-total" ref={ref}>
      <strong key={scans} className="effort-count">
        {scans}
      </strong>{" "}
      {label}
    </p>
  );
}

export function Effort() {
  const { t } = useTranslation();
  const count = SHOP.length;
  return (
    <section className="effort" id="effort" aria-labelledby="effort-title">
      <Tapes />
      <div className="site-width">
        <p className="site-kicker">{t("landing.effort.kicker")}</p>
        <h2 id="effort-title">
          {t("landing.effort.title", { count })} <em>{t("landing.effort.accent")}</em>
        </h2>
        <div className="effort-math">
          <article className="effort-card effort-slow">
            <h3>{t("landing.effort.slowTitle")}</h3>
            <p className="effort-body">{t("landing.effort.slowBody")}</p>
            <div className="effort-chores" aria-hidden="true">
              <ol>
                {[...SHOP, ...SHOP].map((name, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: The list repeats itself to scroll without a seam.
                  <li key={index} className="effort-chore">
                    <Icon name="barcode" size={22} />
                    {t("landing.effort.scan", { number: (index % count) + 1, count })}
                    <FoodIcon name={name} />
                  </li>
                ))}
              </ol>
            </div>
            <ScanTotal count={count} label={t("landing.effort.slowTotal")} />
          </article>
          <article className="effort-card effort-fast">
            <h3>{t("landing.effort.fastTitle")}</h3>
            <p className="effort-body">{t("landing.effort.fastBody")}</p>
            <div className="effort-shelf" aria-hidden="true">
              {SHOP.map((name, index) => (
                <span key={name} style={step(index)}>
                  <FoodIcon name={name} />
                </span>
              ))}
              <span className="effort-done" style={step(count)}>
                <Icon name="check" size={26} />
              </span>
            </div>
            <p className="effort-total">
              <strong className="effort-count">1</strong> {t("landing.effort.fastTotal")}
            </p>
            <a className="effort-more" href="#receipt-mail">
              {t("landing.effort.fastMore")} <Icon name="down" size={18} />
            </a>
          </article>
        </div>
        <h3 className="swap-title">
          {t("landing.swap.title")} <em>{t("landing.swap.accent")}</em>
        </h3>
        <ul className="swaps">
          {swaps.map(([key, icon], index) => (
            <li key={key} className="swap" style={step(index)}>
              <span className="swap-icon">
                <Icon name={icon} size={24} />
              </span>
              <p className="swap-old">
                <span className="swap-tag">{t("landing.swap.elsewhere")}</span>{" "}
                {t(`landing.swap.${key}Old`)}
              </p>
              <strong className="swap-new">{t(`landing.swap.${key}New`)}</strong>
              <p className="swap-body">{t(`landing.swap.${key}Body`)}</p>
            </li>
          ))}
          <li className="swap swap-bonus">
            <span className="swap-bots">
              {(["gemini", "chatgpt", "claude"] as const).map((bot) => (
                <img
                  key={bot}
                  src={`/assistant-icons/${bot}.svg`}
                  alt=""
                  width="34"
                  height="34"
                  loading="lazy"
                />
              ))}
            </span>
            <strong className="swap-new">{t("landing.swap.botsNew")}</strong>
            <p className="swap-body">{t("landing.swap.botsBody")}</p>
            <a className="effort-more" href="#assistant">
              {t("landing.swap.botsMore")} <Icon name="down" size={18} />
            </a>
          </li>
          <li className="swap swap-honest">
            <strong className="swap-new">{t("landing.swap.notTitle")}</strong>
            <ul className="swap-reasons">
              {(["Nutrition", "Stores", "Receipt"] as const).map((reason) => (
                <li key={reason} className="swap-reason">
                  <Icon name="close" size={18} />
                  {t(`landing.swap.not${reason}`)}
                </li>
              ))}
            </ul>
          </li>
        </ul>
        <p className="effort-note">{t("landing.swap.note")}</p>
      </div>
    </section>
  );
}
