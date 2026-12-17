import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { FoodIcon, useLanguage, useLotName } from "../ui/parts";
import { CATALOG, type Taught } from "./demoReceipt";
import "./ScanRecap.css";

export function SpongeIcon() {
  return (
    <svg aria-hidden="true" className="size-[76%]" viewBox="0 0 100 100">
      <path d="M9 37L67 14L93 36V67L33 89L9 69Z" fill="#ffd46d" stroke="#513e24" strokeWidth="3" />
      <path d="M9 37L67 14L93 36L33 59Z" fill="#51a579" stroke="#233f30" strokeWidth="3" />
      <path d="M34 59V87" stroke="#b37c28" strokeWidth="2" />
      <g fill="#c28836">
        <circle cx="54" cy="66" r="5" />
        <circle cx="72" cy="57" r="3" />
        <circle cx="77" cy="66" r="2" />
      </g>
    </svg>
  );
}

function Correction({ line }: { line: Taught }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotName = useLotName();
  const { key, food, variant, original } = line;
  if (!food) {
    return (
      <>
        {key === "sponge" && <SpongeIcon />}
        <b lang={language} className="recap-stamp">
          {t("add.receipt.notFood")}
        </b>
      </>
    );
  }
  if (key === "cake" && food.id === CATALOG.cake) {
    return (
      <div className="recap-swap">
        <span className="recap-icons">
          <FoodIcon name="cheese" />
          <FoodIcon name={food.icon ?? "cake-slice"} />
        </span>
        <span className="recap-morph">
          <span>{t("flows.welcome.demo.cheeseGuess")}</span>
          <span>{lotName(food, variant)}</span>
        </span>
      </div>
    );
  }
  return (
    <>
      {original === "unknown" && (
        <span className="recap-unknown">{t("add.receipt.needsFood")}</span>
      )}
      <div className="recap-result">
        {food.icon && <FoodIcon name={food.icon} variant={variant} />}
        {key === "grapes" && variant ? (
          <span>
            {food.names[language]} <b>{variant}</b>
          </span>
        ) : (
          lotName(food, variant)
        )}
      </div>
    </>
  );
}

function ReceiptCard({
  line,
  front,
}: {
  line: Taught;
  front?: { onResolve: () => void; onAdvance: () => void };
}) {
  return (
    <div
      className={front ? "recap-card recap-front" : "recap-card recap-back"}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) front?.onAdvance();
      }}
    >
      <div className="font-mono text-sm font-bold tracking-wide">{line.printed}</div>
      <div
        className="recap-match"
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) front?.onResolve();
        }}
      >
        <Correction line={line} />
      </div>
    </div>
  );
}

function CorrectionLoop({ taught }: { taught: readonly Taught[] }) {
  const { t } = useTranslation();
  const [{ turn, resolved }, setCard] = useState({ turn: 0, resolved: false });
  const [paused, setPaused] = useState(false);
  const count = taught.length;
  const index = turn % count;
  const current = taught[index];
  const next = taught[(index + 1) % count];
  if (!current) return null;
  return (
    <div className="recap-loop" data-paused={paused}>
      <div role="img" aria-label={t("flows.welcome.demo.scanSummary", { count })}>
        <div aria-hidden="true" className="recap-deck" key={turn} data-last={index === count - 1}>
          {next && <ReceiptCard line={next} />}
          <ReceiptCard
            line={current}
            front={{
              onResolve: () => setCard({ turn, resolved: true }),
              onAdvance: () => setCard({ turn: turn + 1, resolved: false }),
            }}
          />
        </div>
        <p
          aria-hidden="true"
          className="m-0 text-balance text-[clamp(16px,5vw,20px)] font-extrabold leading-tight text-brand-ink tabular-nums"
        >
          <span className="recap-count">
            {t("flows.welcome.demo.reviewCount", { count: count - index - Number(resolved) })}
          </span>
          <span className="recap-static">{t("flows.welcome.demo.reviewCount", { count: 0 })}</span>
        </p>
      </div>
      <button
        type="button"
        className="recap-toggle pressable text-brand-ink"
        onClick={() => setPaused(!paused)}
        aria-label={
          paused ? t("flows.welcome.demo.resumeRecap") : t("flows.welcome.demo.pauseRecap")
        }
      >
        <Icon name={paused ? "play" : "pause"} size={16} />
      </button>
    </div>
  );
}

export function ScanRecap({ taught }: { taught: readonly Taught[] }) {
  const { t } = useTranslation();
  const filterId = useId();
  return (
    <header
      className="scan-recap text-center"
      style={{ "--recap-filter": `url(#${filterId})` } as React.CSSProperties}
    >
      <svg aria-hidden="true" width="0" height="0" className="absolute">
        <filter id={filterId}>
          <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" />
        </filter>
      </svg>
      <div className="inline-flex items-center gap-1.5 text-sm font-extrabold text-brand-ink">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current">
          <path d="M9 3C10 10 11 12 18 13C11 14 10 16 9 23C8 16 7 14 0 13C7 12 8 10 9 3Z" />
          <path d="M18 0Q18 5 24 6Q18 7 18 12Q17 7 12 6Q17 5 18 0Z" />
        </svg>
        {t("flows.welcome.demo.learnedTitle")}
      </div>
      <h1 className="m-0 font-black tracking-tight">
        {t("flows.welcome.demo.correctOnce")}
        <br />
        <span className="relative inline-block text-brand-ink">
          {t("flows.welcome.demo.remembers")}
          <svg
            aria-hidden="true"
            viewBox="0 0 280 14"
            preserveAspectRatio="none"
            className="absolute -bottom-[0.18em] left-0 h-[0.35em] w-full"
          >
            <path
              className="recap-underline stroke-amber-fill"
              pathLength="1"
              d="M4 10Q115 -2 276 7"
              strokeWidth="7"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </span>
      </h1>
      <p className="mx-auto mt-4 mb-0 max-w-xs text-balance font-semibold leading-snug text-ink-2">
        {t("flows.welcome.demo.learnedBody")}
      </p>
      {taught.length > 0 && <CorrectionLoop taught={taught} />}
    </header>
  );
}
