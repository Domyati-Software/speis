import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useData, useMe, useStock, useUpdateMe, useUpdateMembership } from "../data/queries";
import { type PushState, usePush } from "../pwa/push";
import type { Name, State } from "../ui/changes";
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
import { SettingCard } from "./SettingCard";

const ROW = "m-0 px-3.5 py-2.5 text-note font-semibold text-ink-2";
const ACTION =
  "pressable flex min-h-12 w-full items-center justify-center text-sm font-extrabold text-brand-ink disabled:opacity-50";

/** Whether this phone can show notifications at all, and what to do when it cannot. */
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
  async function act(
    action: () => Promise<unknown>,
    what: Name = (t) => t("ended.change.reminders"),
  ): Promise<State> {
    setBusy(true);
    const state = await change(what, action);
    setBusy(false);
    return state;
  }
  return (
    <section className="flex flex-col gap-2.5">
      {push.state && (
        <SettingCard>
          <PushRow
            state={push.state}
            busy={busy}
            onAllow={() => act(push.allow, (t) => t("ended.change.push"))}
            onSignUp={() => act(push.signUp, (t) => t("ended.change.push"))}
          />
        </SettingCard>
      )}
      <CheckRow householdId={householdId} />
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
        <SettingCard>
          <SwitchRow
            title={t("flows.reminder.expiry")}
            line={t(household.isMain ? "flows.reminder.main" : "flows.reminder.secondary", {
              name: household.name,
            })}
            checked={household.notifyExpiry}
            onChange={(on) => {
              if (!on && household.isMain) setConfirming(true);
              else void act(() => updateMembership({ notify_expiry: on }));
            }}
          />
          {household.notifyExpiry && (
            <ExpiryWarningDays
              days={household.expiryWarningDays}
              disabled={busy}
              onChange={(days) => act(() => updateMembership({ expiry_warning_days: days }))}
            />
          )}
        </SettingCard>
        <SettingCard>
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
        </SettingCard>
        <SettingCard>
          <SwitchRow
            title={t("flows.reminder.freezer")}
            line={t("flows.reminder.freezerHint", { household: household.name })}
            checked={household.notifyFreezer}
            onChange={(on) => act(() => updateMembership({ notify_freezer: on }))}
          />
          {household.notifyFreezer && (
            <FreezerReminderSetting
              afterMonths={household.freezerAfterMonths}
              everyDays={household.freezerEveryDays}
              disabled={busy}
              onChangeMonths={(months) =>
                act(() => updateMembership({ freezer_after_months: months }))
              }
              onChangeDays={(days) => act(() => updateMembership({ freezer_every_days: days }))}
            />
          )}
        </SettingCard>
        {(household.notifyExpiry || household.notifyCheck || household.notifyFreezer) && (
          <SettingCard>
            <div className="px-3.5 pt-3">
              <span className="block text-base font-extrabold">{t("flows.reminder.at")}</span>
              <span className="block text-note font-semibold text-ink-2">
                {t("flows.reminder.hint")}
              </span>
            </div>
            <ReminderTimes
              times={me.digestTimes}
              disabled={busy}
              onChange={(times) => act(() => updateMe({ digest_times: times }))}
            />
          </SettingCard>
        )}
        <SettingCard>
          <SwitchRow
            title={t("flows.reminder.trips")}
            line={t("flows.reminder.tripsHint", { household: household.name })}
            checked={household.notifyTrips}
            onChange={(on) => act(() => updateMembership({ notify_trips: on }))}
          />
        </SettingCard>
        <SettingCard>
          <SwitchRow
            title={t("flows.reminder.receipts")}
            line={t("flows.reminder.receiptsHint")}
            checked={household.notifyReceipts}
            onChange={(on) => act(() => updateMembership({ notify_receipts: on }))}
          />
          {household.notifyReceipts && (
            <ReceiptPushSetting
              receiptPushSilent={household.receiptPushSilent}
              onChangeSilent={(silent) =>
                act(() => updateMembership({ receipt_push_silent: silent }))
              }
            />
          )}
        </SettingCard>
        <SettingCard>
          <SwitchRow
            title={t("flows.reminder.afterShop")}
            line={t("flows.reminder.afterShopHint")}
            checked={household.showAfterShop}
            onChange={(on) => act(() => updateMembership({ show_after_shop: on }))}
          />
          {household.showAfterShop && (
            <AfterShopSetting
              delayMinutes={household.checkReminderDelayMinutes}
              disabled={busy}
              onChangeDelay={(minutes) =>
                act(() => updateMembership({ check_reminder_delay_minutes: minutes }))
              }
            />
          )}
        </SettingCard>
      </fieldset>
      <SettingCard>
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
      </SettingCard>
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
