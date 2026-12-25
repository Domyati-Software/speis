import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { Tile, useLotName } from "../ui/parts";
import type { Taught } from "./demoReceipt";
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

/**
 * The lines the person fixed, each as Speis read it today and as it will read it next time. The
 * two columns are the lesson: what is amber on the left is already right on the right.
 */
function Comparison({ taught }: { taught: readonly Taught[] }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const count = taught.length;
  return (
    <table className="recap-compare mx-auto w-full max-w-sm table-fixed border-separate border-spacing-x-2 border-spacing-y-1.5">
      <caption className="sr-only">{t("flows.welcome.demo.scanSummary", { count })}</caption>
      <colgroup>
        <col className="w-[41%]" />
        <col />
      </colgroup>
      <thead>
        <tr className="text-sm font-extrabold">
          <th scope="col" className="text-amber-ink">
            {t("flows.welcome.demo.today")}
          </th>
          <th scope="col" className="text-brand-ink">
            {t("flows.welcome.demo.nextTime")}
          </th>
        </tr>
      </thead>
      <tbody>
        {taught.map(({ key, printed, food, variant, original }) => (
          <tr key={key}>
            <td className="relative rounded-xl bg-amber-soft px-2.5 py-2 text-left align-middle">
              <span className="block break-words font-mono text-xs font-bold">{printed}</span>
              <span className="recap-was block text-xs font-extrabold text-amber-ink">
                {original === "unknown"
                  ? t("flows.welcome.demo.beforeUnknown")
                  : key === "cake"
                    ? t("flows.welcome.demo.beforeGuess", {
                        name: t("flows.welcome.demo.cheeseGuess"),
                      })
                    : t("add.receipt.guess")}
              </span>
              <span
                aria-hidden="true"
                className="absolute top-1/2 -right-[15px] z-10 flex size-[22px] -translate-y-1/2 items-center justify-center rounded-full bg-card text-brand-ink shadow-sm"
              >
                <Icon name="chevronRight" size={14} strokeWidth={3} />
              </span>
            </td>
            <td className="rounded-xl bg-brand-soft py-2 pr-2 pl-3.5 text-left align-middle">
              <span className="flex items-center gap-2.5">
                <span className="relative shrink-0">
                  {food ? (
                    <Tile
                      short={food.short}
                      icon={food.icon}
                      variant={variant}
                      tile={food.tile}
                      size="sm"
                      homemade={food.homemade}
                    />
                  ) : (
                    <span
                      data-tile="grey"
                      className="flex size-[34px] items-center justify-center rounded-[10px] bg-[var(--tb)]"
                    >
                      {key === "sponge" && <SpongeIcon />}
                    </span>
                  )}
                  <span className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-brand text-white shadow-[0_0_0_2px_var(--color-brand-soft)]">
                    <Icon name="check" size={10} strokeWidth={4} />
                  </span>
                </span>
                <span className="min-w-0 flex-1 text-note font-extrabold leading-tight">
                  {food ? lotName(food, variant) : t("add.receipt.notFood")}
                </span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="text-sm font-extrabold tabular-nums">
          <td className="text-amber-ink">{t("flows.welcome.demo.corrected", { count })}</td>
          <td className="text-brand-ink">{t("flows.welcome.demo.toCheck", { count: 0 })}</td>
        </tr>
      </tfoot>
    </table>
  );
}

export function ScanRecap({ taught }: { taught: readonly Taught[] }) {
  const { t } = useTranslation();
  return (
    <header className="scan-recap text-center">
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
      {taught.length > 0 && <Comparison taught={taught} />}
      <p className="mx-auto mt-3 mb-0 max-w-xs text-balance font-semibold leading-snug text-ink-2">
        {t("flows.welcome.demo.learnedBody")}
      </p>
    </header>
  );
}
