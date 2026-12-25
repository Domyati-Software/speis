import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChangeFirstCheck, useFirstCheck } from "../data/firstCheck";
import { useFoodMap, useMe, useUpdateMe } from "../data/queries";
import type { ApiBooking, ApiCheckOptions, ApiLotKey } from "../data/speis";
import { useServerChange } from "../household/parts";
import {
  type CheckView,
  checkView,
  lotOf,
  type Place,
  slotLabel,
  weekday,
} from "./firstCheckState";
import { Icon } from "./Icon";
import type { StockItem } from "./model";
import { Checkbox, Choice, useLanguage, useLotName } from "./parts";

/**
 * The one check before the next shop, and what this person did with it on this visit: offered,
 * unticked, in the reminder card and, once reminders are on, in its place on Home; the person's
 * booking with a way to cancel it; or who else booked it.
 */
export function useCheckOffer(householdId: string, place: Place) {
  const me = useMe().data;
  const { data: check, isLoading } = useFirstCheck(householdId);
  const change = useChangeFirstCheck(householdId);
  const server = useServerChange();
  const updateMe = useUpdateMe();
  const pushOn = (me?.pushDevices ?? 0) > 0;
  const household = me?.households.find((h) => h.id === householdId);
  // An offer unticked on this visit stays on screen, so it can be ticked again.
  const [unticked, setUnticked] = useState<ApiCheckOptions | null>(null);
  const [picked, setPicked] = useState<ApiBooking | null>(null);
  // Ticked before reminders are on: the household's one check is booked once they are.
  const [waiting, setWaiting] = useState<ApiBooking | null>(null);
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The box ticks at once, and follows the server's answer when it comes.
  const [ticked, setTicked] = useState<boolean | null>(null);
  const answer = checkView({
    // Without the account, a booking would look as if no device received it.
    check: me ? check : undefined,
    unticked,
    picked,
    waiting,
    place,
    pushOn,
    pausedUntil: me?.remindersPausedUntil ?? null,
    expiry: household?.notifyExpiry ?? true,
    fridgeCheck: household?.notifyCheck ?? true,
    closed,
  });
  const view = answer.kind === "offer" && ticked !== null ? { ...answer, checked: ticked } : answer;

  const act = async (tick: boolean, action: () => Promise<unknown>) => {
    setBusy(true);
    setTicked(tick);
    try {
      await server(action);
    } finally {
      setBusy(false);
      setTicked(null);
    }
  };
  const book = (booking: ApiBooking) => {
    setPicked(booking);
    if (!pushOn) return setWaiting(booking);
    void act(true, () => change.book(booking));
  };
  useEffect(() => {
    if (!waiting || !pushOn) return;
    setWaiting(null);
    void act(true, () => change.book(waiting));
  });

  const cancel = () => void act(false, change.cancel);
  // Unticked, the choice stays on screen as it was, to tick again.
  const untick = (options: ApiCheckOptions, choice: ApiBooking) => {
    setPicked(choice);
    if (waiting) return setWaiting(null);
    setUnticked(options);
    cancel();
  };
  const close = () => {
    setClosed(true);
    void server(() => updateMe({ close_prompt: "first_check" }));
  };
  return { view, loading: isLoading || !me, busy, book, cancel, untick, close };
}

type CheckOffer = ReturnType<typeof useCheckOffer>;

/** The check in Settings: the person's own, to cancel, or who else booked it. */
export function FirstCheck({
  householdId,
  stock,
}: {
  householdId: string;
  stock: readonly StockItem[];
}) {
  const offer = useCheckOffer(householdId, "settings");
  return <CheckBody householdId={householdId} stock={stock} offer={offer} />;
}

/** The check without a card of its own, as the reminder card and Settings show it. */
export function CheckBody({
  householdId,
  stock,
  offer: { view, busy, book, cancel, untick },
}: {
  householdId: string;
  stock: readonly StockItem[];
  offer: CheckOffer;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const name = useCheckName(householdId, stock);
  const when = (booking: ApiBooking) => slotLabel(booking.day, booking.time, language);
  switch (view.kind) {
    case "offer":
      return (
        <Offer
          view={view}
          busy={busy}
          name={name}
          label={t("firstCheck.offer", { name: name(view.choice.lot), when: when(view.choice) })}
          onTick={() => (view.checked ? untick(view.options, view.choice) : book(view.choice))}
          onPick={book}
        />
      );
    case "booked":
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={`min-w-0 text-sm font-bold ${view.dropped ? "basis-full" : "flex-1"}`}>
            {t("firstCheck.booked", { name: name(view.booking.lot), when: when(view.booking) })}
            {view.dropped && (
              <span className="block font-semibold text-danger-ink">
                {t(`firstCheck.dropped.${view.dropped}`, { time: view.booking.time })}
              </span>
            )}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={cancel}
            className={`pressable action-text disabled:opacity-50 ${view.dropped ? "-ml-2" : ""}`}
          >
            {t("firstCheck.cancel")}
          </button>
        </div>
      );
    case "taken":
      return (
        <p className="m-0 text-sm font-semibold text-ink-2">
          {t("firstCheck.taken", {
            by: view.by,
            name: name(view.booking.lot),
            when: when(view.booking),
          })}
        </p>
      );
    case "hidden":
      return null;
  }
}

/** The check as a card of its own on Home, once reminders are on. */
export function CheckCard({
  householdId,
  stock,
  offer,
}: {
  householdId: string;
  stock: readonly StockItem[];
  offer: CheckOffer;
}) {
  const { t } = useTranslation();
  const { view, close } = offer;
  return (
    <section
      aria-label={t("firstCheck.label")}
      className="flex items-start gap-3 rounded-2xl bg-card p-3.5"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
        <Icon name="bell" />
      </span>
      <div className="min-w-0 flex-1">
        <CheckBody householdId={householdId} stock={stock} offer={offer} />
        {view.kind === "booked" && view.dropped && (
          <Link
            to="/h/$householdId/settings/$section"
            params={{ householdId, section: "reminder" }}
            className="pressable action-text -ml-2"
          >
            {t("firstCheck.settings")}
            <Icon name="chevronRight" size={16} />
          </Link>
        )}
      </div>
      {view.kind === "offer" && !view.checked && (
        <button
          type="button"
          aria-label={t("firstCheck.close")}
          onClick={close}
          className="pressable -m-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="close" size={16} />
        </button>
      )}
    </section>
  );
}

function Offer({
  view,
  busy,
  name,
  label,
  onTick,
  onPick,
}: {
  view: Extract<CheckView, { kind: "offer" }>;
  busy: boolean;
  name: (lot: ApiLotKey) => string;
  label: string;
  onTick: () => void;
  onPick: (booking: ApiBooking) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { options, choice, checked, waiting, dropped } = view;
  const same = (a: ApiLotKey, b: ApiLotKey) => JSON.stringify(a) === JSON.stringify(b);
  return (
    <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <Checkbox
        checked={checked}
        onChange={onTick}
        className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl text-sm font-bold has-[:focus-visible]:outline-2"
      >
        {label}
      </Checkbox>
      {waiting && (
        <p className="m-0 pl-9 text-sm font-semibold text-ink-2">{t("firstCheck.waiting")}</p>
      )}
      {dropped && dropped !== "time" && (
        <p className="m-0 pl-9 text-sm font-semibold text-danger-ink">
          {t(`firstCheck.dropped.${dropped}`)}
        </p>
      )}
      {dropped === "time" && (
        <div className="flex flex-col gap-1.5 pl-9">
          <p className="m-0 text-sm font-semibold text-danger-ink">
            {t("firstCheck.stale", { time: choice.time })}
          </p>
          {/* Its time is gone: booking again means choosing one of the times there are now. */}
          <Picker label={t("firstCheck.time")}>
            {options.times.map((time) => (
              <Choice key={time} on={false} onClick={() => onPick({ ...choice, time })}>
                {time}
              </Choice>
            ))}
          </Picker>
        </div>
      )}
      {checked && dropped !== "time" && (
        <div className="flex flex-col gap-1.5 pl-9">
          <Picker label={t("firstCheck.food")}>
            {options.lots.slice(0, 4).map((lot) => (
              <Choice
                key={JSON.stringify(lot)}
                on={same(lot, choice.lot)}
                onClick={() => onPick({ ...choice, lot })}
              >
                {name(lot)}
              </Choice>
            ))}
          </Picker>
          <Picker label={t("firstCheck.day")}>
            {options.days.map((day) => (
              <Choice key={day} on={day === choice.day} onClick={() => onPick({ ...choice, day })}>
                {weekday(day, language)}
              </Choice>
            ))}
          </Picker>
          {options.times.length > 1 && (
            <Picker label={t("firstCheck.time")}>
              {options.times.map((time) => (
                <Choice
                  key={time}
                  on={time === choice.time}
                  onClick={() => onPick({ ...choice, time })}
                >
                  {time}
                </Choice>
              ))}
            </Picker>
          )}
        </div>
      )}
    </fieldset>
  );
}

function Picker({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
      {children}
    </fieldset>
  );
}

/** The name of a booked lot, from the stock or, once it is gone, its food. */
function useCheckName(householdId: string, stock: readonly StockItem[]) {
  const lotName = useLotName();
  const foods = useFoodMap(householdId);
  return (lot: ApiLotKey) => {
    const item = lotOf(stock, lot);
    if (item) return lotName(item, item.variant);
    const food = foods?.get(lot.food_id);
    return food ? lotName(food, lot.variant) : "";
  };
}
