import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { useOverlay } from "../ui/overlay";

/** A full screen step of the add screen, such as Quick add. The camera keeps running behind it. */
export function AddPage({
  title,
  subtitle,
  backLabel,
  onBack,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  backLabel: string;
  onBack: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  useOverlay(onBack);
  return (
    <section
      aria-label={title}
      className="unpack-page z-50 bg-canvas text-ink motion-safe:animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pt-[max(16px,env(safe-area-inset-top))] pb-4">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label={backLabel}
            onClick={onBack}
            className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
          >
            <Icon name="back" size={22} />
          </button>
          <div className="min-w-0">
            <h1 className="m-0 text-[22px] font-extrabold leading-tight">{title}</h1>
            {subtitle && <div className="text-[13px] font-semibold text-ink-2">{subtitle}</div>}
          </div>
        </div>
        {children}
      </div>
      {footer}
    </section>
  );
}

export function EstimateBox({
  title,
  body,
  badge,
  urgent = false,
}: {
  title: string;
  body: string;
  badge: string | null;
  urgent?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-extrabold leading-tight">{title}</span>
        <span className="mt-0.5 block text-[13px] font-semibold text-ink-2">{body}</span>
      </span>
      {badge && (
        <span
          className={`shrink-0 self-start whitespace-nowrap rounded-full border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold ${urgent ? "border-transparent bg-amber-fill text-amber-fill-ink" : "border-brand text-brand"}`}
        >
          {badge}
        </span>
      )}
    </div>
  );
}
