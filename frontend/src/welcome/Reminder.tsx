import { useState } from "react";
import { useTranslation } from "react-i18next";
import { rememberDeviceWelcomed } from "../data/device";
import { useData, useUpdateMe } from "../data/queries";
import { useServerChange } from "../household/parts";
import { signUp } from "../pwa/push";
import { Icon } from "../ui/Icon";
import type { Me } from "../ui/model";
import { SectionLabel } from "../ui/parts";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

const REMINDER_PRESETS = [
  { key: "morning", time: "08:00" },
  { key: "midday", time: "12:00" },
  { key: "evening", time: "17:00" },
] as const;

const PRESET_HOURS = new Set(REMINDER_PRESETS.map((p) => Number(p.time.split(":")[0]) % 12));

/** Analog clock face whose hands glide to the chosen reminder time. */
function ReminderClock({ time }: { time: string }) {
  const [hStr = "8", mStr = "0"] = time.split(":");
  const hours = Number(hStr) || 0;
  const minutes = Number(mStr) || 0;
  const minuteDeg = minutes * 6;
  const hourDeg = ((hours % 12) + minutes / 60) * 30;
  const activeHour = hours % 12;

  return (
    <svg aria-hidden="true" viewBox="0 0 100 100" className="size-[84px] shrink-0 overflow-visible">
      <circle cx="50" cy="50" r="46" className="fill-track stroke-line" strokeWidth="2" />
      {Array.from({ length: 12 }, (_, i) => {
        const angle = (i * 30 - 90) * (Math.PI / 180);
        const isCardinal = i % 3 === 0;
        const isPreset = PRESET_HOURS.has(i);
        const isCurrent = i === activeHour && minutes === 0;
        const rOuter = 40;
        const rInner = isCardinal ? 33 : 36;
        if (isPreset) {
          return (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed 12 clock positions
              key={i}
              cx={50 + Math.cos(angle) * 36.5}
              cy={50 + Math.sin(angle) * 36.5}
              r={isCurrent ? 3.2 : 2.3}
              className={isCurrent ? "fill-brand" : "fill-brand-ink opacity-70"}
            />
          );
        }
        return (
          <line
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed 12 clock positions
            key={i}
            x1={50 + Math.cos(angle) * rInner}
            y1={50 + Math.sin(angle) * rInner}
            x2={50 + Math.cos(angle) * rOuter}
            y2={50 + Math.sin(angle) * rOuter}
            className="stroke-ink-2 opacity-50"
            strokeWidth={isCardinal ? 2 : 1.4}
            strokeLinecap="round"
          />
        );
      })}
      <g
        style={{ transform: `rotate(${hourDeg}deg)`, transformOrigin: "50px 50px" }}
        className="motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
      >
        <line
          x1="50"
          y1="50"
          x2="50"
          y2="25"
          className="stroke-ink"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
      </g>
      <g
        style={{ transform: `rotate(${minuteDeg}deg)`, transformOrigin: "50px 50px" }}
        className="motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
      >
        <line
          x1="50"
          y1="50"
          x2="50"
          y2="16"
          className="stroke-brand-ink"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </g>
      <circle cx="50" cy="50" r="3.6" className="fill-brand" />
    </svg>
  );
}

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
  const [time, setTime] = useState(me.digestTime);
  const [other, setOther] = useState(() => !REMINDER_PRESETS.some((p) => p.time === me.digestTime));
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
        void signUp(data, me.id).catch(() => undefined);
      }
    } catch {
      // Permission request failure should still allow saving the reminder preference.
    }
    const ok = await change(() => updateMe({ digest_time: time }));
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
            <span>{time}</span>
          </span>
          <span className="block text-[15px] font-extrabold">
            {t("flows.welcome.notify.exampleTitle")}
          </span>
          <span className="block text-sm text-ink-3">{t("flows.welcome.notify.exampleBody")}</span>
        </span>
      </div>
      <div className="flex flex-col gap-2.5">
        <SectionLabel>{t("flows.welcome.notify.when")}</SectionLabel>
        <div className="flex items-center gap-4 rounded-[18px] bg-card px-4 py-3.5">
          <ReminderClock time={time} />
          <div className="min-w-0 flex-1">
            {other ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-extrabold uppercase tracking-[0.04em] text-ink-2">
                  {t("flows.welcome.notify.customLabel")}
                </span>
                <input
                  type="time"
                  value={time}
                  onChange={(event) => event.target.value && setTime(event.target.value)}
                  className="w-fit rounded-xl border-[1.5px] border-brand bg-track px-3 py-1.5 text-xl font-extrabold tabular-nums text-ink outline-none"
                />
              </label>
            ) : (
              (() => {
                const activePreset =
                  REMINDER_PRESETS.find((p) => p.time === time) ?? REMINDER_PRESETS[0];
                return (
                  <>
                    <div className="text-[28px] font-extrabold leading-none tabular-nums text-ink">
                      {time}
                    </div>
                    <div className="mt-1.5 text-sm font-extrabold text-brand-ink">
                      {t(`flows.welcome.notify.${activePreset.key}` as const)}
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-ink-2">
                      {t(`flows.welcome.notify.${activePreset.key}Hint` as const)}
                    </div>
                  </>
                );
              })()
            )}
          </div>
        </div>
        <fieldset
          aria-label={t("flows.welcome.notify.time")}
          className="m-0 grid grid-cols-2 gap-2 border-0 p-0"
        >
          {REMINDER_PRESETS.map((preset) => {
            const active = !other && time === preset.time;
            return (
              <button
                key={preset.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setOther(false);
                  setTime(preset.time);
                }}
                className={`pressable flex flex-col gap-1 rounded-[16px] border-[1.5px] px-3.5 py-2.5 text-left transition-colors ${
                  active ? "border-brand bg-brand-soft text-ink" : "border-line bg-card text-ink"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-extrabold leading-tight">
                    {t(`flows.welcome.notify.${preset.key}` as const)}
                  </span>
                  <span
                    className={`text-xs font-extrabold tabular-nums ${
                      active ? "text-brand-ink" : "text-ink-2"
                    }`}
                  >
                    {preset.time}
                  </span>
                </span>
                <span className="text-xs font-semibold text-ink-2">
                  {t(`flows.welcome.notify.${preset.key}Hint` as const)}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={other}
            onClick={() => setOther(true)}
            className={`pressable flex flex-col gap-1 rounded-[16px] border-[1.5px] px-3.5 py-2.5 text-left transition-colors ${
              other ? "border-brand bg-brand-soft text-ink" : "border-line bg-card text-ink"
            }`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-[15px] font-extrabold leading-tight">
                {t("flows.welcome.notify.other")}
              </span>
              {other && (
                <span className="text-xs font-extrabold tabular-nums text-brand-ink">{time}</span>
              )}
            </span>
            <span className="text-xs font-semibold text-ink-2">
              {t("flows.welcome.notify.otherHint")}
            </span>
          </button>
        </fieldset>
      </div>
    </Page>
  );
}
