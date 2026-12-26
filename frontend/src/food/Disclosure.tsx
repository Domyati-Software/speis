import { type ReactNode, useState } from "react";
import { Icon, type IconName } from "../ui/Icon";

export function DisclosurePanel({
  id,
  open,
  className = "",
  children,
}: {
  id?: string;
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      aria-hidden={!open}
      inert={!open || undefined}
      className={`disclosure-panel ${open ? "is-open" : ""}`}
    >
      {/* Clip, not hidden: a hidden box can still scroll while it opens, which moves a button away
       * from the press on it. */}
      <div className={`min-h-0 min-w-0 overflow-clip ${className}`}>{children}</div>
    </div>
  );
}

/**
 * Collapsible card header + animated panel. Use `detached` when the revealed children are
 * themselves standalone cards (e.g. ProductSettings) instead of rows inside one card.
 */
export function DisclosureCard({
  icon,
  title,
  subtitle,
  count,
  label,
  detached = false,
  children,
}: {
  icon: IconName;
  title: string;
  subtitle?: string;
  count?: number;
  label?: string;
  detached?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-label={label}
      className={detached ? "flex flex-col" : "overflow-hidden rounded-2xl bg-card"}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className={`pressable flex min-h-14 w-full items-center gap-3 px-3.5 text-left ${
          detached ? "rounded-2xl bg-card py-2.5" : ""
        }`}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-chip text-ink-3">
          <Icon name={icon} size={19} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-extrabold text-ink">{title}</span>
          {subtitle && (
            <span className="block truncate text-note font-semibold text-ink-2">{subtitle}</span>
          )}
        </span>
        {count !== undefined && (
          <span className="text-sm font-bold tabular-nums text-ink-2">{count}</span>
        )}
        <Icon
          name="chevronDown"
          className={`disclosure-chevron text-ink-2 ${open ? "is-open" : ""}`}
        />
      </button>
      <DisclosurePanel open={open} className={detached ? "-mx-1 px-1 pb-1" : ""}>
        {children}
      </DisclosurePanel>
    </section>
  );
}
