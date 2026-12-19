import { useTranslation } from "react-i18next";
import { DEFAULT_HOME_ICON, HOME_ICONS, type HomeIcon } from "./model";

export function firstUnusedHomeIcon(used: readonly HomeIcon[]): HomeIcon {
  const taken = new Set(used);
  return HOME_ICONS.find((icon) => !taken.has(icon)) ?? DEFAULT_HOME_ICON;
}

const BADGE_SIZES = {
  sm: "size-9",
  md: "size-11",
  lg: "size-14",
} as const;

export function HomeIconBadge({
  icon,
  size = "md",
  active = false,
}: {
  icon: HomeIcon;
  size?: "sm" | "md" | "lg";
  active?: boolean;
}) {
  return (
    <span
      className={`inline-flex shrink-0 overflow-hidden rounded-full bg-chip ${BADGE_SIZES[size]} ${active ? "ring-2 ring-brand" : "ring-1 ring-line"}`}
    >
      <img
        src={`/homes/${icon}.webp`}
        alt=""
        draggable={false}
        className="size-full select-none object-cover"
      />
    </span>
  );
}

export function HomeIconPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  value: HomeIcon;
  onChange: (icon: HomeIcon) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-4 gap-2">
      {HOME_ICONS.map((icon) => {
        const selected = icon === value;
        return (
          <button
            key={icon}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onChange(icon)}
            className={`pressable flex flex-col items-center gap-1 rounded-2xl px-1.5 py-2 text-center transition-colors ${
              selected
                ? "bg-brand-soft text-brand-ink ring-2 ring-brand"
                : "bg-card text-ink-2 ring-1 ring-line hover:bg-chip"
            }`}
          >
            <HomeIconBadge icon={icon} size={compact ? "sm" : "md"} active={selected} />
            <span className="w-full truncate text-[11px] font-bold leading-tight">
              {t(`household.icons.${icon}`)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
