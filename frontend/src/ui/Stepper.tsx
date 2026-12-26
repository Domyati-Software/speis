import { type CSSProperties, type ReactNode, useState } from "react";
import { Icon } from "./Icon";
import { Replay } from "./Replay";
import { roomFor, withoutSpareZeros } from "./roomFor";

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
  /** What is being typed, and the number that Escape and an empty field bring back. */
  const [typing, setTyping] = useState<{ draft: string; before: number } | null>(null);
  /** The size of the field that was just left. The number keeps it, so the button that a finger is
   * already on does not move away from under it. */
  const [left, setLeft] = useState<CSSProperties>();
  const tick = <Tick value={value} />;

  /** The number follows the typing, so leaving the field changes nothing around it. The field always
   * shows the number that would be saved: too much turns into the most there can be at once, and too
   * little empties the field, which then shows the number from before in grey. */
  const type = (typed: string, before: number) => {
    const number = Number(typed);
    const draft = number > max ? String(max) : number < min ? "" : withoutSpareZeros(typed);
    setTyping({ draft, before });
    const next = draft === "" ? before : Number(draft);
    if (next !== value) onChange(next);
  };
  const leave = ({ offsetWidth, offsetHeight }: HTMLElement) => {
    setLeft({ minWidth: offsetWidth, minHeight: offsetHeight });
    setTyping(null);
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
        (editable && typing ? (
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={label}
            value={typing.draft}
            placeholder={String(typing.before)}
            onChange={(event) => type(event.target.value.replace(/\D/g, ""), typing.before)}
            onBlur={(event) => leave(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === "Enter") leave(event.currentTarget);
              if (event.key === "Escape") {
                event.preventDefault();
                leave(event.currentTarget);
                if (typing.before !== value) onChange(typing.before);
              }
            }}
            ref={(el) => el?.focus()}
            style={{ minWidth: roomFor(typing.draft || String(typing.before)) }}
            className={`w-12 rounded-lg border-[1.5px] border-brand bg-card px-1 text-center text-base font-extrabold tabular-nums outline-none placeholder:text-ink-2 ${size === "pill" ? "" : count}`}
          />
        ) : editable ? (
          <button
            type="button"
            onClick={() => setTyping({ draft: String(value), before: value })}
            aria-live="polite"
            style={left}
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
