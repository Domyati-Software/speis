import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AccountHint } from "./AccountHint";
import { Icon } from "./Icon";

/**
 * An empty household asks for one real item: the thing nobody wants to buy twice. Search comes
 * first, a receipt or a barcode are the other ways in, and practice is there for whoever wants it.
 */
export function FirstRun({ householdId, as = "h1" }: { householdId: string; as?: "h1" | "h2" }) {
  const { t } = useTranslation();
  const Heading = as;
  const others = [
    { mode: "photo", icon: "receipt", label: t("firstRun.photo") },
    { mode: "barcode", icon: "barcode", label: t("firstRun.scan") },
  ] as const;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[1fr_38%] items-center gap-x-2 gap-y-3 rounded-3xl bg-[var(--panel)] p-5 sm:grid-cols-[1fr_39%] sm:gap-x-6 sm:gap-y-4 sm:p-8 lg:px-12 lg:py-10">
        <Heading className="app-display text-[clamp(1.75rem,4vw,3rem)] text-brand-ink">
          {t("firstRun.title")}
        </Heading>
        <img
          src="/market-basket.webp"
          width={840}
          height={560}
          alt=""
          className="w-full max-w-[390px] justify-self-center sm:col-start-2 sm:row-span-4 sm:row-start-1"
        />
        <p className="col-span-full max-w-md text-[15px] font-semibold leading-relaxed text-ink-3 sm:col-span-1 sm:text-lg">
          {t("firstRun.body")}
        </p>
        <Link
          to="/h/$householdId/add"
          params={{ householdId }}
          state={{ addMode: "search" }}
          className="pressable col-span-full mt-1 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-4 font-extrabold text-white sm:col-span-1 sm:mt-2 sm:justify-self-start sm:px-6"
        >
          <Icon name="plus" size={22} />
          {t("firstRun.addOne")}
        </Link>
        <div className="col-span-full flex flex-wrap gap-2 sm:col-span-1">
          {others.map((way) => (
            <Link
              key={way.mode}
              to="/h/$householdId/add"
              params={{ householdId }}
              state={{ addMode: way.mode }}
              className="pressable flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-card px-3 text-sm font-extrabold text-brand-ink sm:flex-none"
            >
              <Icon name={way.icon} size={18} />
              {way.label}
            </Link>
          ))}
        </div>
      </div>
      <Link
        to="/h/$householdId/guide"
        params={{ householdId }}
        search={{ topic: "receipt" }}
        className="pressable inline-flex min-h-11 w-fit items-center gap-1.5 self-center px-2 text-sm font-bold text-brand-ink hover:underline"
      >
        <Icon name="play" size={14} />
        {t("home.replayReceipt")}
      </Link>
      <AccountHint />
    </div>
  );
}
