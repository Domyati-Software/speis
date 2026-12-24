import { Link, useMatch } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useChangeCheckReminder } from "../data/checkReminder";
import { useFoodMap, useMe, useStock } from "../data/queries";
import { useServerChange } from "../household/parts";
import { skippedLotIds } from "../ui/drift";
import { Icon } from "../ui/Icon";
import type { IsoDate } from "../ui/model";
import { listMotion } from "../ui/motion";
import { useLanguage, useToday } from "../ui/parts";
import { useOnline } from "../ui/useOnline";
import { afterShop, forgetShop, nextReminderClock, useShop } from "./afterShop";
import type { Bought } from "./overlap";
import { ReplacementPrompt } from "./ReplacementPrompt";

const HOUR = 60 * 60 * 1000;
const ACTION = "pressable action-inline";

/**
 * After a receipt was added: asks about the older lots it probably replaced, and offers the
 * fridge check now or one reminder for it later. Every answer is one tap, and none is needed:
 * what stays unanswered is asked by the next fridge check. A reminder that is booked shows on
 * Eat soon until it goes out, with a way to cancel it.
 */
export function AfterShopCard({ householdId }: { householdId: string }) {
  const today = useToday();
  const shop = useShop(householdId, today);
  const onEatSoon = useMatch({
    from: "/h/$householdId/_tabs/",
    shouldThrow: false,
    select: () => true,
  });
  if (!shop && !onEatSoon) return null;
  return <AfterShopCardBody householdId={householdId} today={today} shop={shop} />;
}

function AfterShopCardBody({
  householdId,
  today,
  shop,
}: {
  householdId: string;
  today: IsoDate;
  shop: Bought[] | null;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const online = useOnline();
  const me = useMe().data;
  const household = me?.households.find((h) => h.id === householdId);
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const change = useChangeCheckReminder(householdId);
  const server = useServerChange();
  const [busy, setBusy] = useState(false);
  if (!me || !household || !stock || !foods) return null;

  const now = new Date();
  const view = afterShop({
    shop,
    stock,
    foods,
    today,
    now,
    skipped: shop ? skippedLotIds(householdId, today) : new Set(),
    remindAt: household.checkRemindAt,
    reachable:
      online && me.pushDevices > 0 && household.notifyCheck && me.remindersPausedUntil === null,
  });
  if (!view) return null;

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await server(action);
    } finally {
      setBusy(false);
    }
  };
  const clock = (at: Date) =>
    at.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  const next = view.canRemind ? nextReminderClock(me.digestTimes, now) : null;
  const row = "border-divider border-t pt-3";

  return (
    <section
      ref={listMotion}
      aria-label={t("afterShop.label")}
      className="card-reveal surface-group mx-4 mt-4 flex flex-col gap-3 p-3.5"
    >
      {shop && (
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-label m-0 flex items-center gap-2">
            <Icon name="basket" size={18} />
            {t("afterShop.label")}
          </h2>
          <button
            type="button"
            aria-label={t("afterShop.close")}
            onClick={() => forgetShop(householdId)}
            className="pressable -m-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 pointer-hover:bg-chip"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {view.questions.map((item) => (
        <ReplacementPrompt key={item.id} householdId={householdId} item={item} className={row} />
      ))}
      {view.check > 0 && (
        <div data-motion className={`flex flex-col gap-2 ${row}`}>
          <p className="m-0 text-sm font-bold text-ink">
            {t("afterShop.check", { count: view.check })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/h/$householdId/check"
              params={{ householdId }}
              onClick={() => forgetShop(householdId)}
              className={`${ACTION} action-secondary`}
            >
              <Icon name="fridgeCheck" size={18} />
              {t("afterShop.now")}
            </Link>
            {view.canRemind && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => change.at(new Date(Date.now() + HOUR)))}
                  className={`${ACTION} action-outline`}
                >
                  {t("afterShop.inAnHour")}
                </button>
                {next && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act(change.withNextReminder)}
                    className={`${ACTION} action-outline`}
                  >
                    {t("afterShop.atNext", { time: next })}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {view.bookedAt && (
        <div
          data-motion
          className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${shop ? row : ""}`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-bold">
            <Icon name="bell" size={18} className="shrink-0 text-brand-ink" />
            {t("afterShop.booked", { time: clock(new Date(view.bookedAt)) })}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(change.cancel)}
            className="pressable min-h-11 px-1 text-sm font-extrabold text-brand-ink disabled:opacity-50"
          >
            {t("afterShop.cancel")}
          </button>
        </div>
      )}
    </section>
  );
}
