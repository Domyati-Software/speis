import { useTranslation } from "react-i18next";
import type { Receipt } from "../ui/model";
import { useLanguage } from "../ui/parts";
import "./PaperReceipt.css";

function MarketLogo() {
  return (
    <div className="flex items-center justify-center gap-1.5 font-sans text-title font-black tracking-[-0.055em] leading-none">
      <svg aria-hidden="true" viewBox="0 0 32 32" className="size-7">
        <rect width="32" height="32" rx="7" fill="currentColor" />
        <g fill="#faf9f2">
          <path d="M16 3Q10 10 16 14Q22 10 16 3" />
          <path d="M6 9Q14 10 15 18Q7 17 6 9M26 9Q18 10 17 18Q25 17 26 9" />
          <path d="M6 17Q14 18 15 26Q7 25 6 17M26 17Q18 18 17 26Q25 25 26 17" />
        </g>
      </svg>
      KORNMARKT
    </div>
  );
}

/** The demo prints the same lines that the user will review. */
export function PaperReceipt({ sample }: { sample: Receipt }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const amount = new Intl.NumberFormat(language, { minimumFractionDigits: 2 });
  const price = (cents: number) => amount.format(cents / 100);
  const total = price(sample.items.reduce((sum, item) => sum + (item.unitPriceCents ?? 0), 0));
  return (
    <div
      role="img"
      aria-label={t("flows.welcome.demo.receiptLabel")}
      className="mx-auto w-full max-w-[272px] -rotate-1 drop-shadow-[1px_5px_6px_rgba(27,42,30,.2)]"
    >
      <div className="sample-slip font-mono tabular-nums">
        <MarketLogo />
        <div className="mt-1 text-center text-micro uppercase [@media(max-height:700px)]:hidden">
          {t("flows.welcome.demo.receiptStore")} · Berlin-Mitte
        </div>
        <div className="mt-2 flex justify-between text-micro uppercase">
          <span>14.03.2026 17:42</span>
          <span>{t("flows.welcome.demo.receiptTill")}</span>
        </div>
        <ul className="my-1.5 list-none border-y border-dashed border-current/70 px-0 py-1.5">
          {sample.items.map((item) => (
            <li key={item.name} className="flex justify-between gap-1">
              <span>{item.name}</span>
              <span className="shrink-0">{price(item.unitPriceCents ?? 0)}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-between text-base font-bold max-[15rem]:text-control leading-tight">
          <span>{t("flows.welcome.demo.receiptTotal")}</span>
          <span>{total}</span>
        </div>
        <div className="flex justify-between text-micro uppercase [@media(max-height:700px)]:hidden">
          <span>{t("flows.welcome.demo.receiptCard")}</span>
          <span>{total}</span>
        </div>
        <svg
          aria-hidden="true"
          viewBox="0 0 164 24"
          className="mx-auto mt-2 h-6 w-full [@media(max-height:700px)]:h-4"
        >
          <path
            d="M0 12H164"
            stroke="currentColor"
            strokeWidth="24"
            strokeDasharray="2 1 1 2 3 2 1 1 2 3 1 2 4 1 1 2 2 1 1 3 3 1 2 1 1 1 2 2 1 3 4 1 2 2 3 1 1 2 1 1 3 2 1 2 2 3 1 1 3 2"
          />
        </svg>
        <div className="mt-1.5 text-center text-micro font-bold uppercase tracking-widest">
          *** {t("flows.welcome.demo.receiptLabel")} ***
        </div>
      </div>
    </div>
  );
}
