import { type ComponentProps, useState } from "react";
import { useTranslation } from "react-i18next";
import { useData, useMe, useSetNotifications, useUpdateMe } from "../data/queries";
import { type PushState, usePush } from "../pwa/push";
import { Icon } from "../ui/Icon";
import { SectionTitle, SwitchRow } from "../ui/parts";
import { useServerChange } from "./parts";

const ROW = "m-0 border-divider border-t px-3.5 py-2.5 text-[13px] font-semibold text-ink-2";
const ACTION =
  "pressable flex min-h-12 w-full items-center justify-center border-divider border-t text-sm font-extrabold text-brand-ink disabled:opacity-50";

/** What this phone's push state looks like under the time picker. */
function PushRow({
  state,
  time,
  busy,
  onAllow,
  onSignUp,
}: {
  state: PushState;
  time: string | null;
  busy: boolean;
  onAllow: () => void;
  onSignUp: () => void;
}) {
  const { t } = useTranslation();
  switch (state) {
    case "on":
      return (
        <p className={`${ROW} flex items-center gap-2 text-brand-ink`}>
          <Icon name="check" size={16} />
          {time ? t("flows.reminder.on", { time }) : t("flows.reminder.registered")}
        </p>
      );
    case "not-signed-up":
      return (
        <>
          <p className={ROW}>{t("flows.reminder.notSignedUp")}</p>
          <button type="button" disabled={busy} onClick={onSignUp} className={ACTION}>
            {t("flows.reminder.tryAgain")}
          </button>
        </>
      );
    case "ask":
      return (
        <button type="button" disabled={busy} onClick={onAllow} className={ACTION}>
          {t("flows.reminder.allow")}
        </button>
      );
    case "blocked":
      return (
        <div className={ROW}>
          <span className="block font-extrabold text-ink">{t("flows.reminder.blocked")}</span>
          {t("flows.reminder.blockedHow")}
        </div>
      );
    case "home-screen-only":
      return <p className={ROW}>{t("flows.reminder.homeScreenOnly")}</p>;
    case "unsupported":
      return <p className={ROW}>{t("flows.reminder.unsupported")}</p>;
  }
}

function NotificationSwitch({
  save,
  ...props
}: Omit<ComponentProps<typeof SwitchRow>, "onChange" | "busy"> & {
  save: (on: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const change = useServerChange();
  return (
    <SwitchRow
      {...props}
      busy={busy}
      onChange={(on) => {
        setBusy(true);
        void change(() => save(on)).finally(() => setBusy(false));
      }}
    />
  );
}

/** When the daily reminder arrives, whether this phone gets it, and whether you hear when
 * someone of this household goes shopping. */
export function Reminder({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const updateMe = useUpdateMe();
  const setNotifications = useSetNotifications(householdId);
  const change = useServerChange();
  const push = usePush(useData(), me?.id);
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const household = me.households.find((h) => h.id === householdId);
  const act = (action: () => Promise<void>) => {
    setBusy(true);
    void action()
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <section className="flex flex-col gap-1.5">
      <SectionTitle>{t("flows.reminder.title")}</SectionTitle>
      <div className="overflow-hidden rounded-2xl bg-card">
        <label className="flex min-h-14 items-center gap-3 px-3.5">
          <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
            <Icon name="bell" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-extrabold">{t("flows.reminder.at")}</span>
            <span className="block text-xs font-semibold text-ink-2">
              {t("flows.reminder.hint")}
            </span>
          </span>
          <input
            type="time"
            value={me.digestTime}
            onChange={(event) => {
              if (event.target.value) {
                void change(() => updateMe({ digest_time: event.target.value }));
              }
            }}
            className="h-11 rounded-xl border-[1.5px] border-line bg-card px-2 text-base font-bold text-ink outline-none focus:border-brand"
          />
        </label>
        {push.state && (
          <PushRow
            state={push.state}
            time={household?.notifyExpiry ? me.digestTime : null}
            busy={busy}
            onAllow={() => act(push.allow)}
            onSignUp={() => act(push.signUp)}
          />
        )}
      </div>
      {household && (
        <NotificationSwitch
          title={t("flows.reminder.expiry")}
          line={t("flows.reminder.expiryHint", { household: household.name })}
          checked={household.notifyExpiry}
          save={(on) => setNotifications("notifyExpiry", on)}
        />
      )}
      {household && (
        <NotificationSwitch
          title={t("flows.reminder.trips")}
          line={t("flows.reminder.tripsHint", { household: household.name })}
          checked={household.notifyTrips}
          save={(on) => setNotifications("notifyTrips", on)}
        />
      )}
    </section>
  );
}
