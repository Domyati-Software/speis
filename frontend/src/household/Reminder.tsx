import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useData, useMe, useStock, useUpdateMe, useUpdateMembership } from "../data/queries";
import { type PushState, usePush } from "../pwa/push";
import { FirstCheck } from "../ui/FirstCheck";
import { Icon } from "../ui/Icon";
import { formatDayMonth } from "../ui/model";
import { Checkbox, PrimaryButton, SwitchRow, useLanguage } from "../ui/parts";
import { ReminderTimes } from "../ui/ReminderTimes";
import { Sheet } from "../ui/Sheet";
import { AfterShopSetting } from "./AfterShopSetting";
import { CheckReminderSetting } from "./CheckReminderSetting";
import { ExpiryWarningDays } from "./ExpiryWarningDays";
import { FreezerReminderSetting } from "./FreezerReminderSetting";
import { useServerChange } from "./parts";
import { ReceiptPushSetting } from "./ReceiptPushSetting";

const ROW = "m-0 px-3.5 py-2.5 text-note font-semibold text-ink-2";
const ACTION =
  "pressable flex min-h-12 w-full items-center justify-center text-sm font-extrabold text-brand-ink disabled:opacity-50";

/** What this phone's push state looks like under the time picker. */
function PushRow({
  state,
  busy,
  onAllow,
  onSignUp,
}: {
  state: PushState;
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
          {t("flows.reminder.on")}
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

function ConfirmMute({
  name,
  onClose,
  onMute,
}: {
  name: string;
  onClose: () => void;
  onMute: () => void;
}) {
  const { t } = useTranslation();
  const [confirmed, setConfirmed] = useState(false);
  const title = t("flows.reminder.muteTitle", { name });
  return (
    <Sheet title={title} onClose={onClose} surface="card">
      <p className="m-0 text-sm font-semibold text-ink-2">{t("flows.reminder.muteBody")}</p>
      <Checkbox
        checked={confirmed}
        onChange={() => setConfirmed(!confirmed)}
        className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl text-sm font-bold has-[:focus-visible]:outline-2"
      >
        {t("flows.reminder.confirmMute")}
      </Checkbox>
      <PrimaryButton onClick={onClose}>{t("flows.reminder.keep")}</PrimaryButton>
      <button
        type="button"
        data-tone="danger"
        className="pressable action-text disabled:opacity-40 -mx-2"
        disabled={!confirmed}
        onClick={onMute}
      >
        {t("flows.reminder.mute")}
      </button>
    </Sheet>
  );
}
/** The person's own check before the next shop, to cancel, or who else booked it. */
function CheckRow({ householdId }: { householdId: string }) {
  const stock = useStock(householdId).data;
  // Empty while there is no check to show.
  return stock ? (
    <div className="rounded-3xl border border-line bg-card px-3.5 py-1.5 empty:hidden">
      <FirstCheck householdId={householdId} stock={stock} place="settings" />
    </div>
  ) : null;
}

export function Reminder({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const me = useMe().data;
  const updateMe = useUpdateMe();
  const updateMembership = useUpdateMembership(householdId);
  const change = useServerChange();
  const push = usePush(useData(), me?.id);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const household = me?.households.find((h) => h.id === householdId);
  if (!me || !household) return null;
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      return await change(action);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-col gap-1.5">
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <SwitchRow
          title={t("flows.reminder.expiry")}
          line={t(household.isMain ? "flows.reminder.main" : "flows.reminder.secondary", {
            name: household.name,
          })}
          checked={household.notifyExpiry}
          onChange={(on) => {
            if (!on && household.isMain) setConfirming(true);
            else act(() => updateMembership({ notify_expiry: on }));
          }}
        />
        {household.notifyExpiry && (
          <div className="overflow-hidden rounded-3xl border border-line bg-card">
            <div className="flex min-h-14 items-center gap-3 px-3.5">
              <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                <Icon name="calendar" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-extrabold">{t("flows.reminder.warningDaysTitle")}</span>
                <span className="block text-xs font-semibold text-ink-2">
                  {t("flows.reminder.warningDaysHint")}
                </span>
              </span>
            </div>
            <ExpiryWarningDays
              days={household.expiryWarningDays}
              disabled={busy}
              onChange={(days) => act(() => updateMembership({ expiry_warning_days: days }))}
            />
          </div>
        )}
        <SwitchRow
          title={t("flows.reminder.check")}
          line={t("flows.reminder.checkHint", { household: household.name })}
          checked={household.notifyCheck}
          onChange={(on) => act(() => updateMembership({ notify_check: on }))}
        />
        {household.notifyCheck && (
          <CheckReminderSetting
            checkEveryDays={household.checkEveryDays}
            combineCheckWithExpiry={household.combineCheckWithExpiry}
            disabled={busy}
            onChangeCadence={(days) => act(() => updateMembership({ check_every_days: days }))}
            onChangeCombine={(combine) =>
              act(() => updateMembership({ combine_check_with_expiry: combine }))
            }
          />
        )}
        <FreezerReminderSetting
          householdName={household.name}
          enabled={household.notifyFreezer}
          afterMonths={household.freezerAfterMonths}
          everyDays={household.freezerEveryDays}
          disabled={busy}
          onToggle={(on) => act(() => updateMembership({ notify_freezer: on }))}
          onChangeMonths={(months) => act(() => updateMembership({ freezer_after_months: months }))}
          onChangeDays={(days) => act(() => updateMembership({ freezer_every_days: days }))}
        />
        {(household.notifyExpiry || household.notifyCheck || household.notifyFreezer) && (
          <div className="overflow-hidden rounded-3xl border border-line bg-card">
            <div className="flex min-h-14 items-center gap-3 px-3.5">
              <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
                <Icon name="bell" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-extrabold">{t("flows.reminder.at")}</span>
                <span className="block text-xs font-semibold text-ink-2">
                  {t("flows.reminder.hint")}
                </span>
              </span>
            </div>
            <ReminderTimes
              times={me.digestTimes}
              disabled={busy}
              onChange={(times) => act(() => updateMe({ digest_times: times }))}
            />
          </div>
        )}
        <SwitchRow
          title={t("flows.reminder.trips")}
          line={t("flows.reminder.tripsHint", { household: household.name })}
          checked={household.notifyTrips}
          onChange={(on) => act(() => updateMembership({ notify_trips: on }))}
        />
        <ReceiptPushSetting
          notifyReceipts={household.notifyReceipts}
          receiptPushSilent={household.receiptPushSilent}
          busy={busy}
          onToggle={(on) => act(() => updateMembership({ notify_receipts: on }))}
          onChangeSilent={(silent) => act(() => updateMembership({ receipt_push_silent: silent }))}
        />
        <AfterShopSetting
          showAfterShop={household.showAfterShop}
          delayMinutes={household.checkReminderDelayMinutes}
          busy={busy}
          onToggle={(on) => act(() => updateMembership({ show_after_shop: on }))}
          onChangeDelay={(minutes) =>
            act(() => updateMembership({ check_reminder_delay_minutes: minutes }))
          }
        />
      </fieldset>
      {push.state && (
        <div className="overflow-hidden rounded-3xl border border-line bg-card">
          <PushRow
            state={push.state}
            busy={busy}
            onAllow={() => act(push.allow)}
            onSignUp={() => act(push.signUp)}
          />
        </div>
      )}
      <CheckRow householdId={householdId} />
      <div className="overflow-hidden rounded-3xl border border-line bg-card">
        {me.remindersPausedUntil ? (
          <div className="flex min-h-14 items-center gap-3 px-3.5">
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold">
                {t("flows.reminder.pausedUntil", {
                  date: formatDayMonth(me.remindersPausedUntil, language),
                })}
              </span>
              <span className="block text-xs font-semibold text-ink-2">
                {t("flows.reminder.pauseHint")}
              </span>
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => act(() => updateMe({ pause_reminders: false }))}
              className="pressable action-text disabled:opacity-50"
            >
              {t("flows.reminder.resume")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(() => updateMe({ pause_reminders: true }))}
            className={ACTION}
          >
            {t("flows.reminder.pause")}
          </button>
        )}
      </div>
      {confirming && (
        <ConfirmMute
          name={household.name}
          onClose={() => setConfirming(false)}
          onMute={() => {
            setConfirming(false);
            act(() => updateMembership({ notify_expiry: false }));
          }}
        />
      )}
    </section>
  );
}
