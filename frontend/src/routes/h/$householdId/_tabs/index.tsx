import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useShopping, useStock, useTrips } from "../../../../data/queries";
import { EatSoon } from "../../../../home/EatSoon";
import { overview, progress, type EatSoon as Schedule } from "../../../../home/overview";
import { Progress } from "../../../../home/Progress";
import { Supplies } from "../../../../home/Supplies";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { BasketCard } from "../../../../ui/BasketCard";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstCheck } from "../../../../ui/FirstCheck";
import { FirstReceiptRecap } from "../../../../ui/FirstReceiptRecap";
import { FirstRun } from "../../../../ui/FirstRun";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { formatDate, type Household, type StockItem } from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import { SkeletonList, useLanguage, useToday } from "../../../../ui/parts";
import { ReminderCard } from "../../../../ui/ReminderCard";
import { offersCheck } from "../../../../ui/reminderCardState";
import { WeekStreak } from "../../../../ui/WeekStreak";

export const Route = createFileRoute("/h/$householdId/_tabs/")({
  component: Home,
});

function Home() {
  const { householdId } = Route.useParams();
  const navigate = useNavigate();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const items = useStock(householdId).data;
  const { trips } = useTrips(householdId);
  const shopping = useShopping(householdId).data;
  if (!items || !household)
    return (
      <TabPage key={householdId} width="wide">
        <SkeletonList count={5} />
      </TabPage>
    );

  const { eatSoon, supplies } = overview(items, household.locations, shopping ?? [], today, trips);
  const summary = progress(household, today);
  const firstRun = !items.length && !household.totalAdded && !summary;
  return (
    <TabPage key={householdId} width="wide">
      <div
        className={
          firstRun
            ? "contents"
            : "grid items-start gap-5 md:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] md:gap-6 lg:gap-10"
        }
      >
        <div className="flex min-w-0 flex-col gap-4">
          <Headline household={household} schedule={eatSoon} firstRun={firstRun} />
          <FirstReceiptRecap householdId={householdId} />
          <BasketCard householdId={householdId} />
          {firstRun ? (
            <FirstRun householdId={householdId} />
          ) : eatSoon.pressing.length ? (
            <EatSoon householdId={householdId} schedule={eatSoon} />
          ) : (
            <FridgeCheckLink householdId={householdId} />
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
          <EbonImports householdId={householdId} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          {!firstRun && <Supplies householdId={householdId} supplies={supplies} />}
          {summary && (
            <Progress
              householdId={householdId}
              summary={summary}
              rescued={household.rescuedThisWeek}
            />
          )}
          <Offer household={household} stock={items} />
        </div>
      </div>
      <ExpiredPrompt householdId={householdId} items={items} />
    </TabPage>
  );
}

function Headline({
  household,
  schedule,
  firstRun,
}: {
  household: Household;
  schedule: Schedule;
  firstRun: boolean;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  const { headlineCount, period } = schedule;
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <time dateTime={today} className="flex items-center gap-2 text-sm font-bold text-ink-2">
          <Icon name="calendar" size={18} />
          <span className="sm:hidden">{formatDate(today, language, "short")}</span>
          <span className="hidden sm:inline">{formatDate(today, language, "long")}</span>
        </time>
        <WeekStreak household={household} />
      </div>
      {!firstRun && (
        <div className="flex items-center justify-between gap-2">
          <h1 className="page-title">
            {headlineCount
              ? t(`home.headline.${period}`, { count: headlineCount })
              : t("home.empty.title")}
          </h1>
          <img
            src="/market-basket.webp"
            width={840}
            height={560}
            alt=""
            className="w-[28%] max-w-36 shrink-0"
          />
        </div>
      )}
    </header>
  );
}

function Offer({ household, stock }: { household: Household; stock: readonly StockItem[] }) {
  const { t } = useTranslation();
  const householdId = household.id;
  const fallback = household.needsInvite ? (
    <Link
      to="/h/$householdId/guide"
      params={{ householdId }}
      search={{ topic: "invite" }}
      className="pressable action-secondary action-compact"
    >
      <Icon name="people" size={20} />
      {t("household.invite")}
    </Link>
  ) : (
    <AssistantPromo householdId={householdId} placement="home" />
  );
  return (
    <ReminderCard
      householdId={householdId}
      stock={stock}
      extra={(card) =>
        offersCheck(card) && <FirstCheck householdId={householdId} stock={stock} place="card" />
      }
      otherwise={
        <FirstCheck householdId={householdId} stock={stock} place="home" otherwise={fallback} />
      }
    />
  );
}
