import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useMcpTokens, useStock } from "../../../../data/queries";
import { CookTonight } from "../../../../recipes/CookTonight";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstRun, StarterGoal } from "../../../../ui/FirstRun";
import { Icon } from "../../../../ui/Icon";
import { formatMoney } from "../../../../ui/impactFormat";
import { MoveSheet, opensSheet, useCanMove } from "../../../../ui/MoveSheet";
import {
  daysBetween,
  formatDate,
  groupByUrgency,
  type Household,
  type IsoDate,
  isStartingStock,
  type Language,
  type StockItem,
  URGENCY_GROUPS,
  type UrgencyGroup,
} from "../../../../ui/model";
import {
  Pill,
  SectionTitle,
  SkeletonList,
  Tile,
  useBadge,
  useLanguage,
  useLotName,
  useToday,
} from "../../../../ui/parts";
import { type StockAction, SwipeCard, showsTimes } from "../../../../ui/StockCard";
import { useTakeOut } from "../../../../ui/TakeOutSheet";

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
    <div className="relative flex flex-col gap-1.5 rounded-[20px] bg-[#1f4d36] p-4 text-white">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-[#9fd3b4]">
          {t("flows.impact.recapKicker", { month: prevMonthName })}
        </span>
        <button
          type="button"
          aria-label={t("flows.impact.recapDismiss")}
          onClick={dismiss}
          className="pressable -m-2 flex size-11 items-center justify-center rounded-full text-[#cfe3d5]"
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
    </div>
  );
}

function AssistantPromo({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const { tokens, isLoading } = useMcpTokens(householdId);
  const storageKey = `speis:mcpPromoDismissed:${householdId}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  });
  if (dismissed || isLoading || tokens.length > 0) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <div className="relative flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3.5">
      <Link
        to="/h/$householdId/settings/$section"
        params={{ householdId, section: "mcp" }}
        className="pressable flex min-w-0 flex-1 items-center gap-3 text-ink no-underline"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="sparkle" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold">{t("home.assistant.title")}</span>
          <span className="block text-[13px] font-semibold text-ink-2">
            {t("home.assistant.body")}
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="shrink-0 text-ink-2" />
      </Link>
      <button
        type="button"
        aria-label={t("home.assistant.dismiss")}
        onClick={dismiss}
        className="pressable -mr-1.5 flex size-9 shrink-0 items-center justify-center rounded-full text-ink-2"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function EatSoon() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const language = useLanguage();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const count = stock.data?.length ?? 0;
  const starting = isStartingStock(count, household?.totalAdded);
  const groups = groupByUrgency(stock.data ?? [], today);
  const urgent = groups.today.length + groups.next3.length > 0;
  const navigate = useNavigate();
  return (
    <div className="tab-page">
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <time dateTime={today} className="flex items-center gap-2 text-sm font-bold text-ink-2">
              <Icon name="calendar" size={18} />
              <span className="sm:hidden">{formatDate(today, language, "short")}</span>
              <span className="hidden sm:inline">{formatDate(today, language, "long")}</span>
            </time>
            <Link
              to="/h/$householdId/remembers"
              params={{ householdId }}
              className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-extrabold text-brand-ink"
            >
              <Icon name="leaf" size={18} />
              {t("remembers.title")}
            </Link>
          </div>
          {stock.isPending ? (
            <span className="my-1 h-8 w-64 animate-skeleton rounded-lg bg-chip" />
          ) : urgent ? (
            <>
              <h1 className="app-display text-[28px] text-brand-ink sm:text-[40px]">
                {groups.today.length > 0
                  ? t("home.headline", { count: groups.today.length })
                  : t("home.headlineSoon", { count: groups.next3.length })}
              </h1>
              <p className="font-semibold text-ink-2">
                {t("home.restCanWait")}
                {household &&
                  household.rescuedThisWeek > 0 &&
                  ` ${t("home.rescued", { count: household.rescuedThisWeek })}`}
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

      <MonthlyRecap
        householdId={householdId}
        household={household}
        today={today}
        language={language}
      />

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

      {stock.isPending ? (
        <SkeletonList count={5} />
      ) : !urgent && !starting ? (
        <NothingUrgent householdId={householdId} later={[...groups.week, ...groups.later]} />
      ) : (
        <>
          {urgent ? (
            <CookTonight householdId={householdId} />
          ) : (
            <FirstRun
              householdId={householdId}
              title={t("firstRun.title")}
              count={count}
              showDemo={starting}
            />
          )}
          {count > 0 && <Groups householdId={householdId} groups={groups} />}
          {urgent && starting && <StarterGoal householdId={householdId} count={count} />}
        </>
      )}
      {household?.needsInvite && (
        <Link
          to="/h/$householdId/guide"
          params={{ householdId }}
          search={{ topic: "invite" }}
          className="pressable flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 py-2 text-sm font-extrabold text-brand-ink"
        >
          <Icon name="people" size={20} />
          {t("household.invite")}
        </Link>
      )}
      <AssistantPromo householdId={householdId} />
      {stock.data && <ExpiredPrompt householdId={householdId} items={stock.data} />}
    </div>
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
  const [openId, setOpenId] = useState<string | null>(null);
  const [moving, setMoving] = useState<StockItem | null>(null);
  const canMove = useCanMove(householdId);
  const hasFreezer =
    useHousehold(householdId).data?.locations.some((location) => location.kind === "freezer") ??
    false;
  const takeOut = useTakeOut(householdId);
  const act = (item: StockItem, action: StockAction) => {
    setOpenId(null);
    takeOut.act(item, action);
  };
  const move = (item: StockItem) => {
    setOpenId(null);
    setMoving(item);
  };

  const sections = URGENCY_GROUPS.map((group) => {
    const items = groups[group];
    if (items.length === 0) return null;
    const hidden = items.length - SHOWN[group];
    return (
      <section key={group} className="flex flex-col gap-2">
        <SectionTitle
          aside={
            hidden > 0 ? (
              <Link
                to="/h/$householdId/inventory"
                params={{ householdId }}
                className="-my-2 inline-flex min-h-11 items-center gap-1 text-sm font-extrabold text-brand-ink hover:underline"
              >
                {t("home.more", { count: hidden })}
              </Link>
            ) : (
              <span className="rounded-full bg-chip px-2.5 py-0.5 text-[13px] font-extrabold tabular-nums">
                {items.length}
              </span>
            )
          }
        >
          {t(`home.groups.${group}`)}
        </SectionTitle>
        <div className="food-grid">
          {items.slice(0, SHOWN[group]).map((item) => (
            <SwipeCard
              key={item.id}
              item={item}
              householdId={householdId}
              open={openId === item.id}
              onOpenChange={(open) => setOpenId(open ? item.id : null)}
              onAction={(action) => act(item, action)}
              onMove={opensSheet(canMove, item) ? () => move(item) : null}
              canFreeze={hasFreezer}
            />
          ))}
        </div>
      </section>
    );
  });
  return (
    <>
      {sections}
      {moving && (
        <MoveSheet householdId={householdId} item={moving} onClose={() => setMoving(null)} />
      )}
      {takeOut.sheet}
    </>
  );
}

function NothingUrgent({ householdId, later }: { householdId: string; later: StockItem[] }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const badge = useBadge();
  const today = useToday();
  const soonest = later[0]?.expiresOn;
  const days = soonest ? daysBetween(today, soonest) : null;
  return (
    <>
      <div className="flex flex-col items-center gap-3 rounded-3xl bg-[var(--panel)] px-4 py-8 text-center">
        <span className="flex size-16 items-center justify-center rounded-full bg-card text-brand-ink">
          <Icon name="leaf" size={34} strokeWidth={1.6} />
        </span>
        <h1 className="app-display text-3xl text-brand-ink sm:text-4xl">{t("home.empty.title")}</h1>
        <p className="m-0 max-w-[300px] text-base text-ink-2">
          {days === null ? t("home.empty.noDates") : t("home.empty.goodFor", { count: days })}
        </p>
      </div>
      {later.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle>{t("home.empty.comingUp")}</SectionTitle>
          <div className="overflow-hidden rounded-2xl bg-card">
            {later.slice(0, 3).map((item) => (
              <Link
                key={item.id}
                to="/h/$householdId/food/$foodId"
                params={{ householdId, foodId: item.foodId }}
                className="flex min-h-[52px] items-center gap-3 border-divider border-t px-3.5 text-[15px] font-bold text-ink no-underline first:border-t-0"
              >
                <Tile
                  short={item.short}
                  icon={item.icon}
                  variant={item.variant}
                  tile={item.tile}
                  size="sm"
                  homemade={item.homemade}
                  count={showsTimes(item) ? item.units : undefined}
                />
                <span className="flex-1">{lotName(item, item.variant)}</span>
                <Pill badge={badge(item)} />
              </Link>
            ))}
          </div>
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
          <span className="block text-[13px] font-semibold text-ink-2">
            {t("home.empty.fridgeCheckHint")}
          </span>
        </span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>
    </>
  );
}
