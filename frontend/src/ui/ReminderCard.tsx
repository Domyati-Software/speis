import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { keys, useData, useMe, useUpdateMe } from "../data/queries";
import { useServerChange } from "../household/parts";
import { usePush } from "../pwa/push";
import { Icon } from "./Icon";
import { type IsoDate, type Language, type Me, remindersPaused, type StockItem } from "./model";
import { useLanguage, useLotName, useToday } from "./parts";
import { type Attempt, type ReminderCard as Card, reminderCard } from "./reminderCardState";

export type ShownCard = Exclude<Card, { kind: "hidden" }>;

/** "18.12." in German, "Dec 18" in English. */
function dayAndMonth(date: IsoDate, language: Language): string {
  const options: Intl.DateTimeFormatOptions =
    language === "de"
      ? { day: "2-digit", month: "2-digit", timeZone: "UTC" }
      : { day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat(language, options).format(new Date(`${date}T00:00:00Z`));
}

/**
 * Home's one offer to remind this account, named after its first real date. `extra` renders a
 * further offer inside the card while it is shown, and `otherwise` in its place while it is not.
 */
export function ReminderCard({
  householdId,
  stock,
  extra,
  otherwise = null,
}: {
  householdId: string;
  stock: readonly StockItem[];
  extra?: (card: ShownCard) => ReactNode;
  /** What shows in the card's place while it is hidden. */
  otherwise?: ReactNode;
}) {
  const me = useMe().data;
  return me ? (
    <Offer me={me} householdId={householdId} stock={stock} extra={extra} otherwise={otherwise} />
  ) : (
    otherwise
  );
}

function Offer({
  me,
  householdId,
  stock,
  extra,
  otherwise,
}: {
  me: Me;
  householdId: string;
  stock: readonly StockItem[];
  extra?: (card: ShownCard) => ReactNode;
  otherwise: ReactNode;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotName = useLotName();
  const today = useToday();
  const queryClient = useQueryClient();
  const updateMe = useUpdateMe();
  const change = useServerChange();
  const push = usePush(useData(), me.id);
  const [attempt, setAttempt] = useState<Attempt>("idle");
  const card = reminderCard({
    push: push.state,
    accountDevices: me.pushDevices,
    closed: me.closedPrompts.includes("reminder_card"),
    expiry: me.households.some((h) => h.id === householdId && h.notifyExpiry),
    paused: remindersPaused(me.remindersPausedUntil, today),
    stock,
    today,
    attempt,
  });
  if (card.kind === "hidden") return otherwise;

  const time = me.digestTimes[0] ?? "08:00";
  const first = t("home.reminder.first", {
    name: lotName(card.first, card.first.variant),
    date: dayAndMonth(card.on, language),
  });
  const turnOn = async () => {
    setAttempt("registering");
    try {
      const outcome = await push.allow();
      if (outcome === "refused") return setAttempt("idle");
      await queryClient.invalidateQueries({ queryKey: keys.me });
      setAttempt("done");
    } catch {
      setAttempt("failed");
    }
  };
  const close = () => {
    setAttempt("closed");
    // Once reminders are on, the account no longer gets the offer anyway.
    if (card.kind !== "done") void change(() => updateMe({ close_prompt: "reminder_card" }));
  };

  return (
    <section
      aria-label={t("home.reminder.label")}
      className="flex flex-col gap-2.5 rounded-[20px] bg-card p-3.5"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name={card.kind === "done" ? "check" : "bell"} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-extrabold leading-snug">
            {card.kind === "done"
              ? t("home.reminder.done", { time })
              : card.kind === "ios-home-screen"
                ? t("home.reminder.homeScreen")
                : t("home.reminder.offer", { time })}
          </span>
          <span className="block text-sm font-semibold text-ink-2">{first}</span>
        </span>
        <button
          type="button"
          aria-label={t("home.reminder.close")}
          onClick={close}
          className="pressable -m-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {card.kind === "ios-home-screen" && (
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-[60px] text-sm font-semibold text-ink-2">
          <li>{t("flows.welcome.home.share")}</li>
          <li>{t("flows.welcome.home.add")}</li>
          <li>{t("flows.welcome.home.open")}</li>
        </ol>
      )}
      {extra?.(card)}
      {card.kind === "failed" && <NotConnected onRetry={() => void turnOn()} />}
      {(card.kind === "offer" || card.kind === "registering") && (
        <button
          type="button"
          disabled={card.kind === "registering"}
          aria-busy={card.kind === "registering"}
          onClick={() => void turnOn()}
          className="pressable flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-4 text-[15px] font-extrabold text-white disabled:opacity-60"
        >
          <Icon name="bell" size={18} />
          {card.kind === "registering" ? t("home.reminder.connecting") : t("home.reminder.turnOn")}
        </button>
      )}
    </section>
  );
}

/** Signing up failed: say so, and let the person try again. */
export function NotConnected({ onRetry, busy }: { onRetry: () => void; busy?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 rounded-2xl bg-danger/10 px-3.5 py-1.5">
      <p role="alert" className="m-0 flex-1 text-sm font-extrabold text-danger-ink">
        {t("flows.reminder.notConnected")}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onRetry}
        className="pressable min-h-11 px-2 text-sm font-extrabold text-brand-ink disabled:opacity-50"
      >
        {t("flows.reminder.retry")}
      </button>
    </div>
  );
}
