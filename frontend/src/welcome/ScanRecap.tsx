import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { FoodIcon, useLanguage } from "../ui/parts";
import type { Taught } from "./demoReceipt";

const DELAY = 260;
const SWEEP = 1800;
const SCAN_DURATION = 5000;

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

export function ScanRecap({ taught }: { taught: readonly Taught[] }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const count = taught.length;
  const beam = useRef<HTMLDivElement>(null);
  const [matched, setMatched] = useState(0);

  useEffect(() => {
    if (!beam.current || !count) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) {
      setMatched(count);
      return;
    }

    const sweep = beam.current.animate(
      [
        { transform: "rotate(0turn)", opacity: 1 },
        {
          transform: "rotate(1turn)",
          opacity: 1,
          offset: SWEEP / SCAN_DURATION,
          // Match the first turn’s speed, then coast to zero over the second.
          easing: "cubic-bezier(0.36, 0.64, 0.66, 1)",
        },
        { transform: "rotate(2turn)", opacity: 0 },
      ],
      { duration: SCAN_DURATION, delay: DELAY, fill: "backwards" },
    );
    const timers = Array.from({ length: count }, (_, i) =>
      window.setTimeout(() => setMatched(i + 1), DELAY + SWEEP * ((i + 0.5) / count)),
    );
    function stop() {
      sweep.cancel();
      for (const timer of timers) window.clearTimeout(timer);
    }
    function finish() {
      stop();
      setMatched(count);
    }
    reduced.addEventListener("change", finish);
    return () => {
      reduced.removeEventListener("change", finish);
      stop();
    };
  }, [count]);

  return (
    <header>
      <h1 className="m-0 flex items-center gap-2 text-[21px] font-extrabold leading-tight text-brand-ink">
        <Icon name="leaf" size={26} />
        {t("flows.welcome.demo.learnedTitle")}
      </h1>
      <p className="mt-1.5 mb-0 text-[15px] font-semibold leading-snug">
        {t("flows.welcome.demo.learnedBody")}
      </p>
      {count > 0 && (
        <div role="img" aria-label={t("flows.welcome.demo.scanSummary", { count })}>
          <div aria-hidden="true" className="flex items-center justify-between gap-1">
            <div className="text-[13px] font-extrabold text-brand-ink">
              <div className="text-xs tracking-wide uppercase">
                {t("flows.welcome.demo.nextScan")}
              </div>
              <div className="my-1 flex items-center gap-2 text-[clamp(36px,12vw,49px)] font-black leading-none tabular-nums">
                <span className="text-ink-2">{count}</span>
                <span className="text-xl">→</span>
                <span>{count - matched}</span>
              </div>
              {t("flows.welcome.demo.reviewCount", { count: count - matched })}
            </div>
            <div className="relative my-1 aspect-square w-[48%] max-w-40 shrink-0">
              <div className="absolute inset-[5%] rounded-full border border-[#509776]/50 bg-[#183e30] bg-[radial-gradient(circle,#0c271e_34%,#467e61_34.4%,transparent_35%,transparent_54%,#538f7544_54.5%,transparent_55%)]" />
              <div
                ref={beam}
                className="absolute inset-[5%] rounded-full bg-[conic-gradient(transparent_284deg,#54fda955_358deg,#9affc4_359.5deg,transparent_360deg)] opacity-0 [mask-image:radial-gradient(circle,transparent_34%,black_35%)]"
              />
              {taught.map(({ food, key, variant }, i) => {
                const angle = ((i + 0.5) / count) * 2 * Math.PI;
                const icon = food?.icon;
                return (
                  <span
                    key={key}
                    className="absolute flex aspect-square w-[24%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#57836e] bg-[#193c31] text-[#e3f3e7] text-xs font-extrabold"
                    style={{
                      left: `${50 + Math.sin(angle) * 39}%`,
                      top: `${50 - Math.cos(angle) * 39}%`,
                    }}
                  >
                    {!food && key === "sponge" ? (
                      <SpongeIcon />
                    ) : !food ? (
                      <Icon name="ban" size={18} />
                    ) : icon ? (
                      <FoodIcon name={icon} variant={variant} />
                    ) : (
                      food.short[language]
                    )}
                    {i < matched && (
                      <span className="absolute -right-1 -bottom-0.5 flex size-4 items-center justify-center rounded-full border border-[#143529] bg-[#a5f8c3] text-[#0c291a]">
                        <Icon name="check" size={12} strokeWidth={3} />
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
