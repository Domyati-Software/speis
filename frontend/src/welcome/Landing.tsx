import { useTranslation } from "react-i18next";
import { EMAIL_STORES, PHOTO_STORES, RECEIPT_STORES, ReceiptStores } from "../add/ReceiptStores";
import { Icon } from "../ui/Icon";
import { shortNames } from "../ui/model";
import { Tile } from "../ui/parts";
import { PublicLayout } from "./PublicLayout";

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
  const { t } = useTranslation();
  return (
    <div className="pantry-photo">
      <img
        src="/groceries-800.webp"
        srcSet="/groceries-800.webp 800w, /groceries-1280.webp 1280w"
        sizes="(max-width: 759px) 94vw, (max-width: 1250px) 46vw, 560px"
        alt=""
        fetchPriority="high"
        width="800"
        height="800"
      />
      <svg className="sun-marks" viewBox="0 0 66 64" aria-hidden="true">
        <path
          d="M9 29Q14 10 20 3M26 38Q43 18 53 15M37 54Q50 49 63 50"
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          strokeLinecap="round"
        />
      </svg>
      <aside className="pantry-note" aria-label={t("landing.hero.previewTitle")}>
        <div className="flex items-center gap-2">
          <Icon name="bell" size={18} />
          <strong>{t("landing.hero.previewTitle")}</strong>
          <span className="note-count">3</span>
        </div>
        <ul>
          {(
            [
              ["tomato", "green", 1],
              ["leafy-green", "green", 2],
              ["milk", "blue", 3],
            ] as const
          ).map(([icon, tile, n]) => (
            <li key={icon}>
              <Tile
                icon={icon}
                tile={tile}
                size="sm"
                short={shortNames(t(`landing.hero.previewItem${n}`))}
              />
              {t(`landing.hero.previewItem${n}`)}
              <span className="expiry-label">{t(`landing.hero.previewItem${n}Meta`)}</span>
            </li>
          ))}
        </ul>
      </aside>
    </div>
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
          {(
            [
              ["camera", "ocr", PHOTO_STORES],
              ["receipt", "pdf", RECEIPT_STORES],
              ["mail", "mail", EMAIL_STORES],
            ] as const
          ).map(([icon, key, stores]) => (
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
          <ul>
            {(
              [
                ["milk", "blue", 1],
                ["bread-loaf", "cream", 2],
                ["sprout", "green", 3],
              ] as const
            ).map(([icon, tile, n]) => (
              <li key={icon}>
                <Tile
                  icon={icon}
                  tile={tile}
                  size="md"
                  short={shortNames(t(`landing.shopping.mockItem${n}`))}
                />
                <div>
                  <b>{t(`landing.shopping.mockItem${n}`)}</b>
                  <span>{t(`landing.shopping.mockClaim${n}`)}</span>
                </div>
                {n === 1 && <Icon name="check" className="ml-auto" size={22} />}
              </li>
            ))}
          </ul>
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

export function Landing() {
  const { t } = useTranslation();
  return (
    <PublicLayout path="/">
      <main>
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
              <a href="#problem" id="landing-hero-secondary">
                {t("landing.hero.ctaSecondary")} <Icon name="down" size={17} />
              </a>
            </div>
          </div>
          <PantryPreview />
        </section>
        <div className="store-line site-width">
          <span>{t("landing.hero.stores")}</span>
          <ReceiptStores
            stores={[...RECEIPT_STORES, ...PHOTO_STORES.filter((store) => store.key === "aldi")]}
          />
        </div>
        <section id="problem" className="site-width how-it-works">
          <h2>{t("landing.problem.title")}</h2>
          <div>
            {(
              [
                ["scan", 1],
                ["fridgeCheck", 2],
                ["basket", 3],
              ] as const
            ).map(([icon, n]) => (
              <article key={icon}>
                <span>
                  <Icon name={icon} size={29} strokeWidth={1.8} />
                </span>
                <h3>{t(`landing.problem.card${n}Title`)}</h3>
                <p>{t(`landing.problem.card${n}Body`)}</p>
              </article>
            ))}
          </div>
        </section>
        <ReceiptGuide />
        <Shopping />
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
