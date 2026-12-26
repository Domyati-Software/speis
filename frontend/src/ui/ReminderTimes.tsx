import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { State } from "./changes";
import { Icon } from "./Icon";
import { Choice, PrimaryButton } from "./parts";
import { Sheet } from "./Sheet";

const REMINDER_PRESETS = [
  { key: "morning", time: "08:00" },
  { key: "midday", time: "12:00" },
  { key: "evening", time: "17:00" },
] as const;

const PRESET_HOURS = new Set(REMINDER_PRESETS.map((p) => Number(p.time.split(":")[0]) % 12));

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
        className="transition-transform duration-300 ease-out"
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
        className="transition-transform duration-300 ease-out"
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

export function ReminderTimes({
  times,
  disabled,
  onChange,
}: {
  times: string[];
  disabled: boolean;
  onChange: (times: string[]) => State | Promise<State>;
}) {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<{ original?: string; value: string } | null>(null);
  const duplicate = editor && editor.value !== editor.original && times.includes(editor.value);
  const remove = (time: string) => onChange(times.filter((value) => value !== time));
  const presetName = (time: string) => {
    const preset = REMINDER_PRESETS.find((each) => each.time === time);
    return preset && t(`flows.welcome.notify.${preset.key}`);
  };
  return (
    <fieldset
      disabled={disabled}
      aria-label={t("flows.welcome.notify.time")}
      className="m-0 flex min-w-0 flex-col gap-2 rounded-2xl border-0 bg-card p-3 disabled:opacity-50"
    >
      {times.map((time) => (
        <div key={time} className="flex items-center gap-2 rounded-xl bg-track">
          <button
            type="button"
            className="pressable flex min-h-12 min-w-0 flex-1 items-center justify-between px-3 text-lg font-extrabold tabular-nums text-ink"
            aria-label={t("flows.reminder.edit", { time })}
            onClick={() => setEditor({ original: time, value: time })}
          >
            <span className="flex flex-wrap items-baseline gap-x-2">
              {time}
              <span className="text-note font-semibold text-ink-2">{presetName(time)}</span>
            </span>
            <Icon name="pencil" size={18} />
          </button>
          {times.length > 1 && (
            <button
              type="button"
              className="pressable grid size-12 place-items-center text-ink-2"
              aria-label={t("flows.reminder.remove", { time })}
              onClick={() => remove(time)}
            >
              <Icon name="bin" size={18} />
            </button>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-1.5">
        {REMINDER_PRESETS.filter(({ time }) => !times.includes(time)).map(({ key, time }) => (
          <Choice key={key} on={false} onClick={() => void onChange([...times, time].sort())}>
            <Icon name="plus" size={14} />
            {t(`flows.welcome.notify.${key}`)} {time}
          </Choice>
        ))}
        <Choice on={false} onClick={() => setEditor({ value: "" })}>
          <Icon name="plus" size={14} />
          {t("flows.reminder.add")}
        </Choice>
      </div>
      {editor && (
        <Sheet title={t("flows.welcome.notify.time")} onClose={() => setEditor(null)}>
          <div className="flex flex-col gap-4 p-4">
            <label className="flex flex-wrap items-center justify-center gap-5">
              <ReminderClock time={editor.value} />
              <span className="flex min-w-0 flex-col gap-1 text-sm font-bold">
                {t("flows.welcome.notify.customLabel")}
                <input
                  type="time"
                  value={editor.value}
                  onChange={(event) => setEditor({ ...editor, value: event.target.value })}
                  className="max-w-full rounded-xl border-[1.5px] border-brand bg-card px-3 py-2 text-xl font-extrabold tabular-nums text-ink max-[20rem]:text-base"
                />
              </span>
            </label>
            {duplicate && (
              <p role="alert" className="text-center text-sm font-bold">
                {t("flows.reminder.duplicate")}
              </p>
            )}
            <PrimaryButton
              disabled={!editor.value || !!duplicate || editor.value === editor.original}
              onClick={async () => {
                const next = times.filter((time) => time !== editor.original);
                const { kind } = await onChange([...next, editor.value].sort());
                if (kind === "saved") setEditor(null);
              }}
            >
              {t("common.save")}
            </PrimaryButton>
          </div>
        </Sheet>
      )}
    </fieldset>
  );
}
