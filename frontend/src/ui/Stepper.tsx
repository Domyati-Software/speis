import { type ReactNode, useState } from "react";
import { Icon } from "./Icon";
import { Replay } from "./Replay";
import { roomFor } from "./roomFor";

const styles = {
  default: {
    container: "gap-3",
    button: "size-11 rounded-full border border-line bg-card text-brand-ink",
    count: "min-w-7 text-xl",
    icon: 18,
  },
  compact: {
    container: "gap-1",
    button: "size-11 rounded-full text-brand-ink pointer-hover:bg-chip",
    count: "w-5 text-lg max-[20rem]:w-auto max-[20rem]:min-w-5",
    icon: 18,
  },
  pill: {
    container: "rounded-full bg-track p-0.5",
    button: "size-11 rounded-full text-ink-3",
    count: "min-w-6 text-xs",
    icon: 14,
  },
};

export function Stepper({
  children,
  value,
  onChange,
  fewer,
  more,
  label,
  min = 1,
  max = 99,
  size = "default",
  editable = false,
}: {
  children?: ReactNode;
  value: number;
  onChange: (value: number) => void;
  fewer: string;
  more: string;
  label?: string;
  min?: number;
  max?: number;
  size?: "default" | "compact" | "pill";
  editable?: boolean;
}) {
  const { container, button, count, icon } = styles[size];
  const step = `pressable flex items-center justify-center disabled:opacity-40 ${button}`;
  const [draft, setDraft] = useState<string | null>(null);
  const tick = <Tick value={value} />;

  const commit = () => {
    if (draft === null) return;
    const parsed = Number.parseInt(draft, 10);
    setDraft(null);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.min(max, Math.max(min, parsed));
      if (clamped !== value) onChange(clamped);
    }
  };

  return (
    <fieldset aria-label={label} className={`flex shrink-0 items-center ${container}`}>
      <button
        type="button"
        aria-label={fewer}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className={step}
      >
        <Icon name="minus" size={icon} />
      </button>
      {children ??
        (editable && draft !== null ? (
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={label}
            value={draft}
            onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") {
                event.preventDefault();
                setDraft(null);
              }
            }}
            maxLength={5}
            ref={(el) => el?.focus()}
            style={{ minWidth: roomFor(draft) }}
            className={`w-12 rounded-lg border-[1.5px] border-brand bg-card px-1 text-center text-base font-extrabold tabular-nums outline-none ${size === "pill" ? "" : count}`}
          />
        ) : editable ? (
          <button
            type="button"
            onClick={() => setDraft(String(value))}
            aria-live="polite"
            className={`pressable min-h-9 rounded-lg bg-track/70 px-2 text-center font-extrabold tabular-nums pointer-hover:bg-track ${count}`}
          >
            {tick}
          </button>
        ) : (
          <span
            aria-live="polite"
            className={`whitespace-nowrap text-center font-extrabold tabular-nums ${count}`}
          >
            {tick}
          </span>
        ))}
      <button
        type="button"
        aria-label={more}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className={step}
      >
        <Icon name="plus" size={icon} />
      </button>
    </fieldset>
  );
}

/** A count that ticks over when it changes. It goes inside the element that reads the count out,
 * because that element has to stay the same one to be heard. */
export function Tick({ value }: { value: number }) {
  return (
    <Replay on={value} play="tick-in" className="inline-block">
      {value}
    </Replay>
  );
}
