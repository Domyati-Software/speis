import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useStock } from "../../../../data/queries";
import { CookTonight } from "../../../../recipes/CookTonight";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstRun, STARTER_GOAL } from "../../../../ui/FirstRun";
import { SettingsLink } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";
import { MoveSheet, opensSheet, useCanMove } from "../../../../ui/MoveSheet";
import {
  daysBetween,
  formatDate,
  groupByUrgency,
  type StockItem,
  URGENCY_GROUPS,
  type UrgencyGroup,
} from "../../../../ui/model";
import {
  AvatarStack,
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

function EatSoon() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const language = useLanguage();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const stock = useStock(householdId);
  const count = stock.data?.length ?? 0;
  const totalAdded = household?.totalAdded;
  const inStarter =
    !stock.isPending &&
    count < STARTER_GOAL &&
    (totalAdded === undefined || totalAdded === null || totalAdded < STARTER_GOAL);
  const groups = groupByUrgency(stock.data ?? [], today);
  const urgent = groups.today.length + groups.next3.length;
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-3.5 px-4 pt-[max(24px,env(safe-area-inset-top))]">
      <header className="mx-1 flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-bold text-ink-2">
            {formatDate(today, language, "long")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <AvatarStack members={household?.members ?? []} />
            <SettingsLink householdId={householdId} />
          </span>
        </div>
        {stock.isPending ? (
          <span className="my-1 h-8 w-4/5 animate-skeleton rounded-lg bg-chip" />
        ) : !inStarter && urgent > 0 ? (
          <>
            <h1 className="m-0 text-[28px] font-extrabold leading-[1.15] tracking-[-0.01em]">
              {groups.today.length > 0
                ? t("home.headline", { count: groups.today.length })
                : t("home.headlineSoon", { count: groups.next3.length })}
            </h1>
            <p className="m-0 text-[15px] text-ink-2">
              {t("home.restCanWait")}
              {household &&
                household.rescuedThisWeek > 0 &&
                ` ${t("home.rescued", { count: household.rescuedThisWeek })}`}
            </p>
          </>
        ) : null}
      </header>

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

      {!inStarter && urgent > 0 && <CookTonight householdId={householdId} />}

      {stock.isPending ? (
        <SkeletonList count={5} />
      ) : inStarter ? (
        <>
          <FirstRun householdId={householdId} title={t("firstRun.title")} count={count} />
          {urgent > 0 && (
            <Groups householdId={householdId} groups={groups} only={["today", "next3"]} />
          )}
        </>
      ) : urgent === 0 ? (
        <NothingUrgent householdId={householdId} later={[...groups.week, ...groups.later]} />
      ) : (
        <Groups householdId={householdId} groups={groups} />
      )}
      {stock.data && <ExpiredPrompt householdId={householdId} items={stock.data} />}
    </div>
  );
}

function Groups({
  householdId,
  groups,
  only = URGENCY_GROUPS,
}: {
  householdId: string;
  groups: Record<UrgencyGroup, StockItem[]>;
  only?: readonly UrgencyGroup[];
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

  const sections = only.map((group) => {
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
                className="text-[13px] font-bold text-brand-ink"
              >
                {t("home.more", { count: hidden })}
              </Link>
            ) : (
              <span className="text-[13px] font-bold">{items.length}</span>
            )
          }
        >
          {t(`home.groups.${group}`)}
        </SectionTitle>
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
      <div className="flex flex-col items-center gap-3 px-3 pt-7 pb-2 text-center">
        <span className="flex size-[132px] items-center justify-center rounded-full bg-brand-soft text-brand">
          <Icon name="leaf" size={64} strokeWidth={1.6} />
        </span>
        <h1 className="m-0 text-[30px] font-extrabold leading-[1.15]">{t("home.empty.title")}</h1>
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
