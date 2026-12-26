import { createElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FoodIconName } from "./foodIcons.gen";
import { resolveIllustration } from "./foodModifiers";
import { Icon, type IconName } from "./Icon";
import {
  type DatedItem,
  displayVariant,
  type ExpiryBadge,
  expiryBadge,
  type IsoDate,
  isExpired,
  type Language,
  type Level,
  lotName,
  type MemberRef,
  type Named,
  type Names,
  namedByVariant,
  type TileHue,
  todayIso,
} from "./model";
import { Replay } from "./Replay";

export function useLanguage(): Language {
  const { i18n } = useTranslation();
  return i18n.language === "en" ? "en" : "de";
}

/** A food's name in the user's language, as "Proteinpudding · Schoko" when a variety is given. */
export function useName(): (names: Names) => string {
  const language = useLanguage();
  return (names) => names[language] || names.de;
}

/** The food of a lot named by its variety, shown where a category would: "Gewürze" for "Zimt". */
export function useLotKind(): (food: Named, variant: string | null) => string | null {
  const name = useName();
  return (food, variant) => (namedByVariant(food, variant) ? name(food.names) : null);
}

/** A lot's name in the app's language: "Proteinpudding · Schoko", or "Zimt" for a spice. */
export function useLotName(): (food: Named, variant: string | null | undefined) => string {
  const name = useName();
  const language = useLanguage();
  return (food, variant) => lotName(name(food.names), food, variant, language);
}

/** A lot's variety in the app's language, or "Ohne Sorte" when none is set. */
export function useVariantLabel(): (
  food: Pick<Named, "variants"> | null | undefined,
  variant: string | null | undefined,
) => string {
  const { t } = useTranslation();
  const language = useLanguage();
  return (food, variant) => (variant ? displayVariant(food, variant, language) : t("variant.none"));
}

const TILE_SIZE = {
  sm: { className: "size-[34px] rounded-lg text-note", showLabel: false },
  md: { className: "size-[38px] rounded-xl text-sm max-[15rem]:text-note", showLabel: false },
  lg: { className: "size-11 rounded-xl text-control", showLabel: false },
  xl: { className: "size-14 rounded-2xl text-lg max-[15rem]:text-lead", showLabel: true },
  category: { className: "size-12 rounded-xl text-lead", showLabel: false },
  /** The food a sheet is about, in its header. */
  sheet: { className: "size-12 rounded-2xl text-lead", showLabel: false },
  hero: { className: "size-[68px] rounded-2xl text-title", showLabel: true },
  card: {
    className: "size-[clamp(76px,14dvh,120px)] rounded-3xl text-[clamp(26px,5dvh,40px)]",
    showLabel: true,
  },
  /** As large as the place it is put in, such as a tile of the mosaic. */
  fill: { className: "size-full rounded-xl text-lead", showLabel: false },
};

export function FoodIcon({
  name,
  variant,
  size,
}: {
  name: FoodIconName;
  variant?: string | null;
  size?: keyof typeof TILE_SIZE;
}) {
  const { nodes, caption } = resolveIllustration(
    name,
    variant,
    size !== undefined && TILE_SIZE[size].showLabel,
  );
  return (
    <svg
      aria-hidden="true"
      className="size-[76%]"
      viewBox="0 0 100 100"
      fill="none"
      stroke="#543321"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {nodes.map(([tag, attrs], index) => createElement(tag, { key: index, ...attrs }))}
      {caption && (
        <text
          x={caption.x}
          y={caption.y}
          dy=".35em"
          textAnchor="middle"
          fontFamily="Arial, sans-serif"
          fontWeight="900"
          fontSize={caption.text.length > 3 ? 23 : 27}
          fill={caption.ink}
          stroke={caption.ink}
          strokeWidth="0.8"
        >
          {caption.text}
        </text>
      )}
    </svg>
  );
}

export function Tile({
  short,
  icon,
  variant,
  tile,
  size = "lg",
  homemade = false,
  count,
  spokenCount = true,
  bump,
}: {
  /** The food's two tile letters; `shortNames` makes them for a name the catalog does not know. */
  short: Names;
  /** Shown in place of the letters. A custom food, a dish or a recipe has none. */
  icon: FoodIconName | null;
  variant?: string | null;
  tile: TileHue;
  size?: keyof typeof TILE_SIZE;
  /** Something the household cooked carries the pot mark. */
  homemade?: boolean;
  /** Quantity badge on the top-right corner when greater than 1. */
  count?: number;
  /** False where the row reads the count out itself, in its place after the name. */
  spokenCount?: boolean;
  /** The quantity badge pops each time this changes. */
  bump?: number;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const largeBadge = size === "xl" || size === "lg" || size === "card";
  return (
    <span
      data-tile={tile}
      className={`relative flex shrink-0 items-center justify-center bg-[var(--tb)] font-extrabold text-[var(--tf)] ${TILE_SIZE[size].className}`}
    >
      {icon ? (
        <FoodIcon name={icon} variant={variant} size={size} />
      ) : (
        <span aria-hidden="true">{short[language] || short.de}</span>
      )}
      {count !== undefined && count > 1 && (
        <Replay
          on={bump}
          play="pop-in"
          className={`absolute -top-1.5 -right-1.5 flex items-center justify-center rounded-full bg-brand font-extrabold text-white shadow-[0_0_0_2px_var(--color-card)] tabular-nums ${largeBadge ? "h-6 min-w-6 px-1.5 text-xs" : "h-5 min-w-5 px-1 text-micro"}`}
        >
          {/* A row that says the count after its name keeps this one out of the name. */}
          <span aria-hidden={spokenCount ? undefined : true}>×{count}</span>
        </Replay>
      )}
      {homemade && (
        <span
          role="img"
          aria-label={t("flows.homemade.mark")}
          className="absolute -right-[5px] -bottom-[5px] flex size-5 items-center justify-center rounded-full bg-brand-ink text-canvas shadow-[0_0_0_2px_var(--color-card)]"
        >
          <Icon name="pot" size={12} />
        </span>
      )}
    </span>
  );
}

const FILLED_BARS: Record<Level, number> = { full: 3, half: 2, low: 1 };

export function LevelBars({ level, large = false }: { level: Level; large?: boolean }) {
  const { t } = useTranslation();
  return (
    <span role="img" aria-label={t(`level.${level}`)} className="inline-flex items-end gap-0.5">
      {[0, 1, 2].map((bar) => (
        <i
          key={bar}
          className={`block rounded-sm ${large ? "h-5 w-[7px]" : "h-3 w-1"} ${bar < FILLED_BARS[level] ? "bg-bar-on" : "bg-bar-off"}`}
        />
      ))}
    </span>
  );
}

/** How full a lot is, as the bars and the word. A lot reads the same wherever it is listed. */
export function LevelLabel({ level }: { level: Level }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="inline-flex">
        <LevelBars level={level} />
      </span>
      {t(`level.${level}`)}
    </span>
  );
}

function badgeClass(badge: ExpiryBadge): string {
  if (badge.tone === "none") return "border-transparent bg-chip text-chip-ink";
  if (badge.filled) {
    return {
      red: "border-transparent bg-danger text-white",
      amber: "border-transparent bg-amber-fill text-amber-fill-ink",
      green: "border-transparent bg-brand text-white",
    }[badge.tone];
  }
  return {
    red: "border-danger-ink text-danger-ink",
    amber: "border-amber-line text-amber-ink",
    green: "border-green-line text-green-line",
  }[badge.tone];
}

export function Pill({ badge, children }: { badge: ExpiryBadge; children?: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 border-[1.5px] px-[9px] py-[3px] text-xs font-extrabold ${children ? "max-w-full rounded-3xl [overflow-wrap:anywhere]" : "whitespace-nowrap rounded-full"} ${badgeClass(badge)}`}
    >
      {badge.check && <Icon name="eye" size={12} />}
      {children ?? badge.label}
    </span>
  );
}

/** How soon, in words alone. In a long list only what is due stands out, by its colour. */
function DueText({ badge }: { badge: ExpiryBadge }) {
  const tone = {
    red: "text-danger-ink",
    amber: "text-amber-ink",
    green: "text-ink",
    none: "text-ink-2",
  };
  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center gap-1 text-sm font-extrabold tabular-nums hyphens-auto [overflow-wrap:anywhere] ${tone[badge.tone]}`}
    >
      {badge.check && <Icon name="eye" size={14} className="shrink-0" />}
      <span className="min-w-0">{badge.label}</span>
    </span>
  );
}

export function useBadge(): (item: DatedItem) => ExpiryBadge {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  return (item) => expiryBadge(item, today, t, language);
}

export function useToday(): IsoDate {
  return todayIso();
}

/** "MHD", read out in full. */
function ShortBestBefore() {
  const { t } = useTranslation();
  return (
    <>
      <span aria-hidden="true" title={t("badge.bestBeforeLong")}>
        {t("badge.bestBeforeShort")}
      </span>
      <span className="sr-only">{t("badge.bestBeforeLong")}</span>
    </>
  );
}

/** A lot's date as a line of text, for a long list. No fill or outline tells a use-by from a
 * best-before date here, so the words always name the kind, and say when the date is a guess. */
export function ExpiryText({ item }: { item: DatedItem }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const badge = expiryBadge(item, today, t, language);
  const useBy = item.dateKind === "use_by";
  const kind = t(`dateKind.${item.dateKind}`);
  const short = language === "de" && !useBy && !badge.check;
  const words = isExpired(item, today)
    ? item.estimated
      ? `${kind} ${badge.caption}`
      : badge.caption
    : useBy
      ? t("badge.useByInline")
      : !short && kind;
  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 hyphens-auto [overflow-wrap:anywhere]">
      {item.expiresOn && short && <ShortBestBefore />}
      <DueText badge={badge} />
      {item.expiresOn && (
        <span className="min-w-0 empty:hidden">
          {[words, item.estimated && t("flows.estimated")].filter(Boolean).join(", ")}
        </span>
      )}
    </span>
  );
}

/** A lot's date as a badge under its caption, for the food page and the quantity sheet. */
export function ExpiryStack({ item }: { item: DatedItem }) {
  const badge = useBadge()(item);
  return (
    <span className="flex max-w-full shrink-0 flex-col items-end gap-[3px] max-[15rem]:shrink">
      {badge.caption && (
        <span className="max-w-[104px] text-right text-xs max-[15rem]:max-w-none font-semibold leading-tight text-ink-2">
          {badge.caption}
        </span>
      )}
      <Pill badge={badge} />
    </span>
  );
}

/** A lot's date in a row on Home: the kind of date, then the badge. */
export function HomeExpiry({ item }: { item: DatedItem }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const badge = useBadge()(item);
  const passed = isExpired(item, useToday());
  // Keep the German abbreviation next to the duration. Past dates retain their full caption.
  const short =
    language === "de" &&
    item.dateKind === "best_before" &&
    item.expiresOn &&
    !item.estimated &&
    !badge.check;
  const caption =
    item.dateKind === "use_by" && item.expiresOn && !passed ? t("badge.useBy") : badge.caption;
  // The pill says how soon. A narrow row spells the kind of date out only once it has passed.
  const spelled = short || passed ? "" : "sr-only @min-[26rem]:not-sr-only";
  return (
    <span className="mr-2 inline-flex max-w-full items-center gap-1.5 align-middle max-[360px]:flex-wrap max-[15rem]:flex-wrap">
      {caption && <span className={spelled}>{short ? <ShortBestBefore /> : caption}</span>}
      <Pill badge={badge} />
    </span>
  );
}

export function Avatar({ member, size = 20 }: { member: MemberRef; size?: number }) {
  return (
    <span
      data-hue={member.hue}
      title={member.name}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--ab)] font-extrabold text-[var(--af)]"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
    >
      {member.initial}
    </span>
  );
}

export function AvatarStack({ members }: { members: readonly MemberRef[] }) {
  return (
    <span className="inline-flex">
      {members.map((member, index) => (
        <span
          key={member.name}
          className={`rounded-full border-2 border-canvas ${index > 0 ? "-ml-2" : ""}`}
        >
          <Avatar member={member} size={28} />
        </span>
      ))}
    </span>
  );
}

/** Empty sections use the same illustrations as the food catalog. */
export function EmptyState({
  icon,
  title,
  body,
  children,
}: {
  icon: "basket" | "book" | "fridgeCheck";
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <section className="flex flex-col items-center gap-3 rounded-3xl border border-line bg-card px-5 py-10 text-center sm:py-16">
      <div aria-hidden="true" className="empty-art mb-3 flex items-center">
        <span
          data-tile="amber"
          className="flex size-14 -rotate-12 items-center justify-center rounded-2xl bg-[var(--tb)] text-[var(--tf)]"
        >
          <FoodIcon name={icon === "book" ? "carrot" : "bread-loaf"} />
        </span>
        <span className="z-10 -mx-1 -mt-2 flex size-[72px] items-center justify-center rounded-2xl bg-brand-soft text-brand-ink ring-4 ring-card">
          <Icon name={icon} size={38} strokeWidth={1.7} />
        </span>
        <span
          data-tile="red"
          className="flex size-14 rotate-12 items-center justify-center rounded-2xl bg-[var(--tb)] text-[var(--tf)]"
        >
          <FoodIcon name={icon === "book" ? "tomato" : "apple"} />
        </span>
      </div>
      <h2 className="feature-title">{title}</h2>
      <p className="max-w-sm text-base font-semibold leading-relaxed text-ink-2">{body}</p>
      {children}
    </section>
  );
}

/** The heading of a group of rows. `count` says how many rows follow, right after the name. */
export function SectionTitle({
  children,
  count,
  filter,
  fold,
  plain = false,
  aside,
}: {
  children: ReactNode;
  count?: number;
  /** What the rows were filtered by, where they can be. A count that differs because the filter
   * does is not a row coming or going, and stays still. */
  filter?: unknown;
  /** Makes the heading a button that folds the rows with the id `rows` away. Once they are, it
   * shows `due`, so food that turned urgent is not out of sight. */
  fold?: { open: boolean; rows: string; onToggle: () => void; due: ExpiryBadge | null };
  /** The count as a bare number, without the chip behind it. */
  plain?: boolean;
  aside?: ReactNode;
}) {
  // A long name breaks beside its count instead of pushing it off the screen.
  const title = (
    <>
      {children}
      {count !== undefined && (
        <>
          {/* Read as "Fridge · 7", the chip being a number without words. */}
          <span className="sr-only"> · </span>
          <CountChip count={count} filter={filter} plain={plain} />
        </>
      )}
    </>
  );
  if (fold) {
    return (
      <h2 className="section-title -my-2">
        <button
          type="button"
          aria-expanded={fold.open}
          aria-controls={fold.open ? fold.rows : undefined}
          onClick={fold.onToggle}
          className="pressable flex min-h-11 w-full items-center gap-2 rounded-xl px-0.5 py-2 text-left"
        >
          {/* Where the badge finds no room beside the name, it moves under it. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="flex min-w-0 max-w-full items-center gap-2 [overflow-wrap:anywhere]">
              {title}
            </span>
            {!fold.open && fold.due && (
              <>
                <span className="-mx-1 text-ink-2"> · </span>
                {fold.due.caption ? (
                  <>
                    <DueText badge={{ ...fold.due, label: `${fold.due.label},` }} />
                    <span className="min-w-0 text-ink-2 text-sm hyphens-auto [overflow-wrap:anywhere]">
                      {fold.due.caption}
                    </span>
                  </>
                ) : (
                  <DueText badge={fold.due} />
                )}
              </>
            )}
          </span>
          <Icon
            name="chevronDown"
            size={18}
            className={`disclosure-chevron mr-3 ml-auto shrink-0 text-ink-2 ${fold.open ? "is-open" : ""}`}
          />
        </button>
      </h2>
    );
  }
  return (
    <div className="mx-0.5 flex items-center justify-between gap-2 text-ink-3 max-[15rem]:flex-wrap">
      <h2 className="section-title flex items-center gap-2 [overflow-wrap:anywhere]">{title}</h2>
      {aside}
    </div>
  );
}

/** How many rows a group holds, the same chip beside every group heading. */
export function CountChip({
  count,
  filter,
  label,
  plain = false,
}: {
  count: number;
  filter?: unknown;
  /** What is counted, read out after the number where the heading does not say it. */
  label?: string;
  plain?: boolean;
}) {
  return (
    <Replay
      on={count}
      scope={filter}
      play="pop-in"
      className={`inline-flex shrink-0 items-center justify-center font-extrabold text-ink-2 tabular-nums ${plain ? "text-sm" : "h-[22px] min-w-[22px] rounded-full bg-chip px-1.5 text-note"}`}
    >
      {count}
      {label && <span className="sr-only"> {label}</span>}
    </Replay>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  size = "md",
  wrap = false,
}: {
  label: string;
  options: readonly { value: T; label: ReactNode; className?: string }[];
  value: T | null;
  onChange: (value: T) => void;
  size?: "md" | "lg";
  wrap?: boolean;
}) {
  const layout = !wrap
    ? "flex max-[15rem]:flex-wrap"
    : options.length > 3
      ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))]"
      : "flex flex-wrap";
  return (
    <fieldset
      aria-label={label}
      className={`m-0 min-w-0 border-0 gap-1 rounded-2xl bg-track p-1 ${layout}`}
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(option.value)}
            className={`pressable flex items-center justify-center gap-1.5 rounded-xl px-2 font-bold ${wrap ? "min-w-11 max-w-full flex-auto [overflow-wrap:anywhere]" : "min-w-0 flex-1 max-[15rem]:flex-auto"} ${size === "lg" ? "min-h-[46px] text-control" : "min-h-11 text-sm"} ${on ? `bg-thumb text-brand-ink shadow-[0_1px_3px_rgba(30,38,33,.14)] ${option.className ?? ""}` : "text-ink-3"}`}
          >
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}

export const SKELETON_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;

export function SkeletonCard() {
  return (
    <div className="flex min-h-[64px] animate-skeleton items-center gap-3 rounded-2xl bg-card px-3 py-2.5">
      <span className="size-11 rounded-xl bg-chip" />
      <span className="flex flex-1 flex-col gap-2">
        <span className="h-3.5 w-2/5 rounded-sm bg-chip" />
        <span className="h-3 w-3/5 rounded-sm bg-chip" />
      </span>
      <span className="h-5 w-14 rounded-full bg-chip" />
    </div>
  );
}

export function SkeletonList({ count = 4 }: { count?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      {SKELETON_KEYS.slice(0, count).map((key) => (
        <SkeletonCard key={key} />
      ))}
    </div>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="page-title">{children}</h1>;
}

export function SectionLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  const className = "section-label mx-1";
  return htmlFor ? (
    <label htmlFor={htmlFor} className={className}>
      {children}
    </label>
  ) : (
    <div className={className}>{children}</div>
  );
}

export function Choice({
  on,
  onClick,
  large = false,
  disabled = false,
  label,
  children,
}: {
  on: boolean;
  onClick: () => void;
  large?: boolean;
  disabled?: boolean;
  /** What a tap does, where the visible text only names the value. */
  label?: string;
  children: ReactNode;
}) {
  // At the ordinary text size the corner covers half the height of one line, so that is a pill.
  // Words that wrap stay clear of it.
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`pressable inline-flex max-w-full items-center gap-1.5 rounded-3xl border-[1.5px] py-1.5 text-left text-sm font-bold tabular-nums [overflow-wrap:anywhere] disabled:opacity-50 ${large ? "min-h-12 px-[11px]" : "min-h-11 px-3.5"} ${on ? "border-brand-ink bg-brand-ink text-canvas" : "border-line bg-card text-ink"}`}
    >
      {children}
    </button>
  );
}

/** The one main action of a screen. `lg` is the bottom bar of the add screen. */
export function PrimaryButton({
  onClick,
  disabled = false,
  type = "button",
  size = "md",
  icon,
  children,
}: {
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  size?: "sm" | "md" | "lg";
  icon?: IconName;
  children: ReactNode;
}) {
  const dimensions = {
    sm: "action-compact",
    md: "",
    lg: "shadow-md",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`pressable action-primary w-full ${dimensions[size]}`}
    >
      {icon && <Icon name={icon} size={size === "lg" ? 22 : 20} />}
      {children}
    </button>
  );
}

/** A checkbox drawn as a box with a tick, in a label that holds `children` and the focus ring. */
export function Checkbox({
  describedBy,
  checked,
  onChange,
  label,
  size = "md",
  className,
  children,
}: {
  checked: boolean;
  onChange: () => void;
  size?: "md" | "lg";
  describedBy?: string;
  /** For a checkbox without visible text. */
  label?: string;
  className: string;
  children?: ReactNode;
}) {
  return (
    <label className={className}>
      <span className="relative flex shrink-0">
        <span
          aria-hidden="true"
          className={`flex items-center justify-center rounded-lg border-2 transition-colors duration-150 ${size === "lg" ? "size-8" : "size-6"} ${checked ? "border-brand bg-brand text-white" : "border-ink-2/75"}`}
        >
          {checked && (
            <Icon name="check" size={size === "lg" ? 21 : 16} strokeWidth={3} className="pop-in" />
          )}
        </span>
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          aria-label={label}
          aria-describedby={describedBy}
          className="absolute inset-0 m-0 cursor-pointer opacity-0"
        />
      </span>
      {children}
    </label>
  );
}

/** An inline loading spinner sized via `className` (defaults to `size-4`). */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin ${className}`}
    />
  );
}

/** A setting that is on or off, as a card with a title and a line under it. */
export function SwitchRow({
  busy = false,
  locked = false,
  title,
  line,
  checked,
  onChange,
}: {
  title: string;
  line: string;
  checked: boolean;
  busy?: boolean;
  locked?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer touch-manipulation select-none items-center gap-3 rounded-2xl bg-card px-3.5 py-3 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus">
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold">{title}</span>
        <span className="block text-note font-semibold text-ink-2">{line}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        disabled={busy}
        aria-disabled={locked || busy}
        aria-busy={busy}
        aria-checked={checked}
        checked={checked}
        onChange={(event) => !locked && onChange(event.target.checked)}
        className="sr-only"
      />
      <span className={busy || locked ? "opacity-50" : undefined}>
        <SwitchMark on={checked} />
      </span>
    </label>
  );
}

/** The drawn switch, for the element with `role="switch"` around it. `sm` sits in a toolbar. */
export function SwitchMark({ on, size = "md" }: { on: boolean; size?: "sm" | "md" }) {
  const small = size === "sm";
  return (
    <span
      aria-hidden="true"
      className={`relative block shrink-0 rounded-full transition-colors duration-150 motion-reduce:duration-0 ${small ? "h-6 w-10" : "h-8 w-[52px]"} ${on ? "bg-brand" : "bg-bar-off"}`}
    >
      <span
        className={`absolute top-[3px] left-[3px] rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:duration-0 ${small ? "size-[18px]" : "size-[26px]"} ${on ? (small ? "translate-x-4" : "translate-x-5") : ""}`}
      />
    </span>
  );
}
