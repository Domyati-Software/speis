import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useShopping, useStock, useTrips } from "../../../../data/queries";
import { EatSoon } from "../../../../home/EatSoon";
import { Offers } from "../../../../home/Offers";
import { overview, progress, type EatSoon as Schedule } from "../../../../home/overview";
import { Progress } from "../../../../home/Progress";
import { Supplies } from "../../../../home/Supplies";
import { BasketCard, waitingInBasket } from "../../../../ui/BasketCard";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstReceiptRecap } from "../../../../ui/FirstReceiptRecap";
import { FirstRun } from "../../../../ui/FirstRun";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { formatDate, type Household } from "../../../../ui/model";
import { TabPage } from "../../../../ui/Page";
import { SkeletonList, useLanguage, useToday } from "../../../../ui/parts";
import { WeekStreak } from "../../../../ui/WeekStreak";

export const Route = createFileRoute("/h/$householdId/_tabs/")({
  component: Home,
});

function Home() {
  const { householdId } = Route.useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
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
  const basket = waitingInBasket(shopping ?? [], trips);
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
          <Headline
            household={household}
            schedule={eatSoon}
            firstRun={firstRun}
            empty={!items.length}
          />
          <FirstReceiptRecap householdId={householdId} />
          {basket > 0 && <BasketCard householdId={householdId} count={basket} />}
          {firstRun ? (
            <FirstRun householdId={householdId} />
          ) : eatSoon.pressing.length ? (
            <EatSoon householdId={householdId} schedule={eatSoon} />
          ) : items.length ? (
            <FridgeCheckLink householdId={householdId} />
          ) : (
            !basket && (
              <Link
                to="/h/$householdId/add"
                params={{ householdId }}
                className="pressable action-primary"
              >
                <Icon name="basket" size={20} /> {t("home.unpack")}
              </Link>
            )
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
          {summary && <Progress householdId={householdId} summary={summary} />}
          <Offers household={household} stock={items} />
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
  empty,
}: {
  household: Household;
  schedule: Schedule;
  firstRun: boolean;
  empty: boolean;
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
              : t(empty ? "home.emptyStock" : "home.calm")}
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
