import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useStock, useWaitingReceipts } from "../../../../data/queries";
import { CookTonight } from "../../../../recipes/CookTonight";
import { ShareLastMonth } from "../../../../share/ShareSavings";
import { AssistantCard, useAssistantOffer } from "../../../../ui/AssistantPromo";
import { BasketCard } from "../../../../ui/BasketCard";
import { useDismissed } from "../../../../ui/dismissed";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { CheckBody, CheckCard, useCheckOffer } from "../../../../ui/FirstCheck";
import { FirstReceiptRecap } from "../../../../ui/FirstReceiptRecap";
import { FirstRun } from "../../../../ui/FirstRun";
import { checkIsDue } from "../../../../ui/firstCheckState";
import { type HomeBanner, homeBanners } from "../../../../ui/homeBanner";
import { Icon } from "../../../../ui/Icon";
import { formatMoney, formatMonthName } from "../../../../ui/impactFormat";
import {
  daysBetween,
  formatDate,
  groupByUrgency,
  type Household,
  type IsoDate,
  type Language,
  recapMonth,
  type StockItem,
  type UrgencyGroup,
} from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import { SectionTitle, SkeletonList, useLanguage, useToday } from "../../../../ui/parts";
import { ReminderCard, useReminderOffer } from "../../../../ui/ReminderCard";
import { answersTap, offersCheck } from "../../../../ui/reminderCardState";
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
  onDismiss,
}: {
  householdId: string;
  household: Household | undefined;
  today: IsoDate;
  language: Language;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const impact = household?.impactLastMonth;
  const lastMonth = recapMonth(impact, today);
  if (!impact || !lastMonth) return null;

  return (
    <div className="relative flex flex-col gap-1.5 surface-report p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-chart-eaten">
          {t("flows.impact.recapKicker", { month: formatMonthName(lastMonth, language, "long") })}
        </span>
        <button
          type="button"
          aria-label={t("flows.impact.recapDismiss")}
          onClick={onDismiss}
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
      {impact.month && <ShareLastMonth householdId={householdId} month={impact.month} />}
    </div>
  );
}

/**
 * What `homeBanners` picks to show under the food. The offers and what was closed live here, not
 * in the cards, so the next banner follows as soon as one is done.
 */
function SecondaryBanners({
  householdId,
  household,
  stock,
}: {
  householdId: string;
  household: Household | undefined;
  stock: readonly StockItem[] | undefined;
}) {
  const navigate = useNavigate();
  const language = useLanguage();
  const today = useToday();
  const receipts = useWaitingReceipts(householdId);
  const { card, loading: cardLoading, ...reminder } = useReminderOffer(householdId, stock);
  const check = useCheckOffer(householdId, offersCheck(card) ? "card" : "home");
  const [year, month] = today.split("-").map(Number);
  const [recapDismissed, dismissRecap] = useDismissed(
    `speis:recapDismissed:${householdId}:${year}-${month}`,
  );
  const reminders = card.kind !== "hidden" || check.view.kind !== "hidden";
  const [inviteDismissed, dismissInvite] = useDismissed(`speis:inviteDismissed:${householdId}`);
  const assistant = useAssistantOffer(householdId);

  const banners = homeBanners(
    {
      // A receipt thrown away keeps the slot until its undo has passed.
      waitingReceipts: receipts.isLoading ? undefined : (receipts.data?.length ?? 0) > 0,
      monthlyRecap:
        household && recapMonth(household.impactLastMonth, today) !== null && !recapDismissed,
      reminders: reminders || (cardLoading || check.loading ? undefined : false),
      invite: household?.needsInvite && !inviteDismissed,
      assistant: assistant.offered,
    },
    checkIsDue(check.view) || answersTap(card),
  );
  const show = (banner: HomeBanner) => {
    switch (banner) {
      case "waitingReceipts":
        return (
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
        );
      case "monthlyRecap":
        return (
          <MonthlyRecap
            householdId={householdId}
            household={household}
            today={today}
            language={language}
            onDismiss={dismissRecap}
          />
        );
      case "reminders":
        if (!stock) return null;
        return card.kind === "hidden" ? (
          <CheckCard householdId={householdId} stock={stock} offer={check} />
        ) : (
          <ReminderCard card={card} {...reminder}>
            <CheckBody householdId={householdId} stock={stock} offer={check} />
          </ReminderCard>
        );
      case "invite":
        return <InviteBanner householdId={householdId} onDismiss={dismissInvite} />;
      case "assistant":
        return <AssistantCard householdId={householdId} onDismiss={assistant.dismiss} />;
    }
  };
  return banners.map((banner) => <Fragment key={banner}>{show(banner)}</Fragment>);
}

function InviteBanner({ householdId, onDismiss }: { householdId: string; onDismiss: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="flex items-center gap-1 rounded-2xl border border-line bg-panel pr-1 text-brand-ink dark:bg-card">
      <Link
        to="/h/$householdId/guide"
        params={{ householdId }}
        search={{ topic: "invite" }}
        className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl py-2 pl-3.5 text-control font-extrabold text-brand-ink no-underline"
      >
        <Icon name="people" size={20} className="shrink-0" />
        <span className="min-w-0 flex-1">{t("household.invite")}</span>
        <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
      </Link>
      <button
        type="button"
        aria-label={t("household.inviteDismiss")}
        onClick={onDismiss}
        className="pressable icon-button"
      >
        <Icon name="close" size={18} />
      </button>
    </section>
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
      <SecondaryBanners
        key={householdId}
        householdId={householdId}
        household={household}
        stock={stock.data}
      />
      <EbonImports key={`ebons-${householdId}`} householdId={householdId} />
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
