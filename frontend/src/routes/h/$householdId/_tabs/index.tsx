import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useFoodMap, useHousehold, useImpact, useStock } from "../../../../data/queries";
import { CookTonight } from "../../../../recipes/CookTonight";
import { ShareSavings } from "../../../../share/ShareSavings";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { BasketCard } from "../../../../ui/BasketCard";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstCheck } from "../../../../ui/FirstCheck";
import { FirstReceiptRecap } from "../../../../ui/FirstReceiptRecap";
import { FirstRun } from "../../../../ui/FirstRun";
import { Icon } from "../../../../ui/Icon";
import { formatMoney } from "../../../../ui/impactFormat";
import {
  daysBetween,
  formatDate,
  groupByUrgency,
  type Household,
  type IsoDate,
  type Language,
  type StockItem,
  type UrgencyGroup,
} from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import { SectionTitle, SkeletonList, useLanguage, useToday } from "../../../../ui/parts";
import { ReminderCard } from "../../../../ui/ReminderCard";
import { offersCheck } from "../../../../ui/reminderCardState";
import { useStockList } from "../../../../ui/StockList";
import { WeekStreak } from "../../../../ui/WeekStreak";

export const Route = createFileRoute("/h/$householdId/_tabs/")({
  component: EatSoon,
});

const SHOWN: Record<UrgencyGroup, number> = { today: 99, next3: 99, week: 3, later: 3 };

function MonthlyRecap({
  householdId,
  household,
  today,
  language,
}: {
  householdId: string;
  household: Household | undefined;
  today: IsoDate;
  language: Language;
}) {
  const { t } = useTranslation();
  const [year = 2026, month = 1, day = 1] = today.split("-").map(Number);
  const key = `speis:recapDismissed:${householdId}:${year}-${month}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const impact = household?.impactLastMonth;
  if (dismissed || day > 3 || !impact || impact.savedCents <= 0) return null;

  const prevMonthName = new Intl.DateTimeFormat(language, {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 2, 1)));

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <div className="relative flex flex-col gap-1.5 surface-report p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-chart-eaten">
          {t("flows.impact.recapKicker", { month: prevMonthName })}
        </span>
        <button
          type="button"
          aria-label={t("flows.impact.recapDismiss")}
          onClick={dismiss}
          className="pressable -m-2 flex size-11 items-center justify-center rounded-full text-on-forest"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <Link
        to="/h/$householdId/waste"
        params={{ householdId }}
        className="flex flex-col gap-1 text-white no-underline"
      >
        <span className="text-lg font-extrabold leading-snug">
          {t("flows.impact.recapTitle", {
            money: formatMoney(impact.savedCents, impact.currency, language, true),
          })}
        </span>
      </Link>
      <ShareLastMonth
        householdId={householdId}
        month={new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10) as IsoDate}
      />
    </div>
  );
}

/** The recap knows only last month's euro total. Its card needs the whole report. */
function ShareLastMonth({ householdId, month }: { householdId: string; month: IsoDate }) {
  const report = useImpact(householdId, "month", month).data;
  return <ShareSavings report={report} foods={useFoodMap(householdId)} />;
}

/** The reminder offer, with the check before the next shop inside it or in its place. */
function Reminders({ householdId, stock }: { householdId: string; stock: readonly StockItem[] }) {
  return (
    <ReminderCard
      householdId={householdId}
      stock={stock}
      extra={(card) =>
        offersCheck(card) && <FirstCheck householdId={householdId} stock={stock} place="card" />
      }
      otherwise={<FirstCheck householdId={householdId} stock={stock} place="home" />}
    />
  );
}

function EatSoon() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const language = useLanguage();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const empty = (stock.data?.length ?? 0) === 0;
  const groups = groupByUrgency(stock.data ?? [], today);
  const urgent = groups.today.length + groups.next3.length > 0;
  const navigate = useNavigate();
  return (
    <TabPage width="wide">
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <time dateTime={today} className="flex items-center gap-2 text-sm font-bold text-ink-2">
              <Icon name="calendar" size={18} />
              <span className="sm:hidden">{formatDate(today, language, "short")}</span>
              <span className="hidden sm:inline">{formatDate(today, language, "long")}</span>
            </time>
            <WeekStreak household={household} />
          </div>
          {stock.isPending ? (
            <span className="my-1 h-8 w-64 animate-skeleton rounded-lg bg-chip" />
          ) : urgent ? (
            <>
              <h1 className="page-title">
                {groups.today.length > 0
                  ? t("home.headline", { count: groups.today.length })
                  : t("home.headlineSoon", { count: groups.next3.length })}
              </h1>
              <p
                className={`font-semibold text-ink-2 ${household?.rescuedThisWeek ? "" : "hidden sm:block"}`}
              >
                <span className="hidden sm:inline">{t("home.restCanWait")} </span>
                {household &&
                  household.rescuedThisWeek > 0 &&
                  t("home.rescued", { count: household.rescuedThisWeek })}
              </p>
            </>
          ) : null}
        </div>
        {urgent && (
          <img
            src="/market-basket.webp"
            width={840}
            height={560}
            alt=""
            className="hidden w-44 shrink-0 sm:block"
          />
        )}
      </header>

      <FirstReceiptRecap householdId={householdId} />
      <BasketCard householdId={householdId} />
      {stock.isPending ? (
        <SkeletonList count={5} />
      ) : empty ? (
        <FirstRun householdId={householdId} />
      ) : urgent ? (
        <Groups householdId={householdId} groups={groups} />
      ) : (
        <NothingUrgent householdId={householdId} later={[...groups.week, ...groups.later]} />
      )}
      <WaitingReceipts
        householdId={householdId}
        onReview={(receipt) =>
          void navigate({
            to: "/h/$householdId/add",
            params: { householdId },
            search: { receipt: receipt.id },
          })
        }
      />

      <EbonImports key={householdId} householdId={householdId} />
      {stock.data && <Reminders householdId={householdId} stock={stock.data} />}

      <MonthlyRecap
        householdId={householdId}
        household={household}
        today={today}
        language={language}
      />

      {!stock.isPending && <AssistantPromo householdId={householdId} placement="home" />}
      {household?.needsInvite && (
        <Link
          to="/h/$householdId/guide"
          params={{ householdId }}
          search={{ topic: "invite" }}
          className="pressable action-secondary action-compact"
        >
          <Icon name="people" size={20} />
          {t("household.invite")}
        </Link>
      )}
      {stock.data && <ExpiredPrompt householdId={householdId} items={stock.data} />}
    </TabPage>
  );
}

function Groups({
  householdId,
  groups,
}: {
  householdId: string;
  groups: Record<UrgencyGroup, StockItem[]>;
}) {
  const { t } = useTranslation();
  const stock = useStockList(householdId, Object.values(groups).flat());
  const section = (group: UrgencyGroup) => {
    const items = groups[group];
    if (items.length === 0) return null;
    const hidden = items.length - SHOWN[group];
    return (
      <section key={group} className="stock-section">
        <SectionTitle
          count={items.length}
          aside={
            hidden > 0 && (
              <Link
                to="/h/$householdId/inventory"
                params={{ householdId }}
                className="pressable action-text -my-2 -mx-2"
              >
                {t("home.more", { count: hidden })}
              </Link>
            )
          }
        >
          {t(`home.groups.${group}`)}
        </SectionTitle>
        {stock.list(items.slice(0, SHOWN[group]))}
      </section>
    );
  };
  return (
    <>
      {section("today")}
      {section("next3")}
      <CookTonight householdId={householdId} />
      {section("week")}
      {section("later")}
      {stock.sheets}
    </>
  );
}

function NothingUrgent({ householdId, later }: { householdId: string; later: StockItem[] }) {
  const { t } = useTranslation();
  const today = useToday();
  const stock = useStockList(householdId, later);
  const soonest = later[0]?.expiresOn;
  const days = soonest ? daysBetween(today, soonest) : null;
  return (
    <>
      <div className="flex flex-col items-center gap-3 rounded-3xl bg-[var(--panel)] px-4 py-8 text-center">
        <span className="flex size-16 items-center justify-center rounded-full bg-card text-brand-ink">
          <Icon name="leaf" size={34} strokeWidth={1.6} />
        </span>
        <h1 className="page-title">{t("home.empty.title")}</h1>
        <p className="m-0 max-w-[300px] text-base text-ink-2">
          {days === null ? t("home.empty.noDates") : t("home.empty.goodFor", { count: days })}
        </p>
      </div>
      {later.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle>{t("home.empty.comingUp")}</SectionTitle>
          {stock.list(later.slice(0, 3))}
          {stock.sheets}
        </section>
      )}
      <Link
        to="/h/$householdId/check"
        params={{ householdId }}
        className="pressable flex min-h-[60px] items-center gap-3 rounded-2xl bg-card px-4 text-base font-extrabold text-ink no-underline"
      >
        <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="fridgeCheck" />
        </span>
        <span className="flex-1">
          {t("home.empty.fridgeCheck")}
          <span className="block text-note font-semibold text-ink-2">
            {t("home.empty.fridgeCheckHint")}
          </span>
        </span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>
    </>
  );
}
