import type { ReactNode } from "react";
import { Icon } from "./Icon";

const styles = {
  default: {
    container: "gap-3",
    button: "size-10 rounded-full border-[1.5px] border-line bg-card text-brand-ink",
    count: "min-w-7 text-xl",
    icon: 18,
  },
  compact: {
    container: "gap-1",
    button: "h-10 w-9 text-brand-ink",
    count: "w-5 text-lg",
    icon: 18,
  },
  pill: {
    container: "rounded-full bg-track p-0.5",
    button: "size-7 rounded-full text-ink-3",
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
  min = 1,
  max = 99,
  size = "default",
}: {
  children?: ReactNode;
  value: number;
  onChange: (value: number) => void;
  fewer: string;
  more: string;
  min?: number;
  max?: number;
  size?: "default" | "compact" | "pill";
}) {
  const { container, button, count, icon } = styles[size];
  const step = `pressable flex items-center justify-center disabled:opacity-40 ${button}`;
  return (
    <span className={`flex shrink-0 items-center ${container}`}>
      <button
        type="button"
        aria-label={fewer}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className={step}
      >
        <Icon name="minus" size={icon} />
      </button>
      {children ?? (
        <span aria-live="polite" className={`text-center font-extrabold tabular-nums ${count}`}>
          {value}
        </span>
      )}
      <button
        type="button"
        aria-label={more}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className={step}
      >
        <Icon name="plus" size={icon} />
      </button>
    </span>
  );
}
