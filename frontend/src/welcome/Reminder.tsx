import { useState } from "react";
import { useTranslation } from "react-i18next";
import { rememberDeviceWelcomed } from "../data/device";
import { useData, useUpdateMe } from "../data/queries";
import { useServerChange } from "../household/parts";
import { signUp } from "../pwa/push";
import { Icon } from "../ui/Icon";
import type { Me } from "../ui/model";
import { SectionLabel } from "../ui/parts";
import { ReminderTimes } from "../ui/ReminderTimes";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

/** Step 3: when the daily reminder arrives, then the phone's own permission prompt. */
export function Reminder({
  me,
  progress,
  onDone,
  onBack,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const data = useData();
  const updateMe = useUpdateMe();
  const change = useServerChange();
  const [times, setTimes] = useState(me.digestTimes);
  const [preview, setPreview] = useState(times[0]);
  const [busy, setBusy] = useState(false);

  const finish = () => {
    rememberDeviceWelcomed();
    onDone();
  };
  const allow = async () => {
    setBusy(true);
    try {
      if ("Notification" in window && Notification.permission === "default") {
        await Notification.requestPermission();
      }
      // Signing up waits for the service worker, so the steps go on without it.
      if ("Notification" in window && Notification.permission === "granted") {
        void signUp(data).catch(() => undefined);
      }
    } catch {
      // Permission request failure should still allow saving the reminder preference.
    }
    const ok = await change(() => updateMe({ digest_times: times }));
    setBusy(false);
    if (ok) finish();
  };

  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void allow()}
            className="pressable flex min-h-[60px] w-full items-center justify-center gap-2.5 rounded-[18px] bg-brand px-5 text-lg font-extrabold text-white disabled:opacity-50"
          >
            <Icon name="bell" size={22} />
            {t("flows.welcome.notify.allow")}
          </button>
          <Quiet onClick={finish}>{t("flows.welcome.notify.notNow")}</Quiet>
          <p className="m-0 -mt-1.5 text-center text-xs font-semibold text-ink-2">
            {t("flows.welcome.notify.confirm")}
          </p>
        </>
      }
    >
      <Heading
        title={t("flows.welcome.notify.title")}
        body={t("flows.welcome.notify.body")}
        icon={
          <span
            aria-hidden="true"
            className="flex size-14 shrink-0 items-center justify-center rounded-[18px] bg-brand-soft text-brand-ink"
          >
            <Icon name="bell" size={28} />
          </span>
        }
      />
      <div
        role="img"
        aria-label={t("flows.welcome.notify.example")}
        className="flex items-start gap-3 rounded-[18px] bg-card px-3.5 py-3 shadow-[0_4px_14px_rgba(30,38,33,.08)]"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-brand text-white">
          <Icon name="leaf" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex justify-between text-xs font-bold text-ink-2">
            <span>SPEIS</span>
            <span>{preview}</span>
          </span>
          <span className="block text-[15px] font-extrabold">
            {t("flows.welcome.notify.exampleTitle")}
          </span>
          <span className="block text-sm text-ink-3">{t("flows.welcome.notify.exampleBody")}</span>
        </span>
      </div>
      <div className="flex flex-col gap-2.5">
        <SectionLabel>{t("flows.welcome.notify.when")}</SectionLabel>
        <ReminderTimes
          times={times}
          disabled={busy}
          onChange={(next) => {
            setPreview(next.find((time) => !times.includes(time)) ?? next[0]);
            setTimes(next);
            return true;
          }}
        />
      </div>
    </Page>
  );
}
