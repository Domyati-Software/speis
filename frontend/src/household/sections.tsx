import { Link } from "@tanstack/react-router";
import type { ParseKeys } from "i18next";
import { type ComponentType, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { useData, useForwardingRequests, useMe } from "../data/queries";
import { usePush } from "../pwa/push";
import { Icon, type IconName } from "../ui/Icon";
import type { Household } from "../ui/model";
import { Segmented } from "../ui/parts";
import { ThemeContext } from "../ui/theme";
import { AnalyticsRow } from "./AnalyticsRow";
import { DeleteAccount } from "./DeleteAccount";
import { Households, Leave } from "./Households";
import { InstallRow } from "./InstallRow";
import { JoinWithCode } from "./JoinWithCode";
import { Locations } from "./Locations";
import { Members } from "./Members";
import { LanguagePicker } from "./parts";
import { ReceiptMail, useOfferedReceiptMail } from "./ReceiptMail";
import { ReceiptShortcut } from "./ReceiptShortcut";
import { Reminder } from "./Reminder";

export type Group = "household" | "device" | "account";

type Props = { household: Household };

/** A settings section: its row on the hub and, for most, a page of its own under settings. */
type Section = { id: string; group: Group; Row: ComponentType<Props> } & (
  | { title: ParseKeys; icon: IconName; Page: ComponentType<Props> }
  | { title?: never; Page?: never }
);

/** Every settings section in hub order. The hub and the section route read only this table. */
export const SECTIONS = [
  { id: "intelligence", group: "household", Row: IntelligenceRow },
  {
    id: "members",
    icon: "people",
    group: "household",
    title: "household.members",
    Row: MembersRow,
    Page: Members,
  },
  {
    id: "locations",
    icon: "box",
    group: "household",
    title: "household.locations.title",
    Row: LocationsRow,
    Page: Locations,
  },
  {
    id: "receipt-mail",
    icon: "mail",
    group: "household",
    title: "household.receiptMail.title",
    Row: ReceiptMailRow,
    Page: ({ household }) => <ReceiptMail householdId={household.id} />,
  },
  {
    id: "receipt-shortcut",
    icon: "camera",
    group: "household",
    title: "household.receiptShortcut.title",
    Row: ReceiptShortcutRow,
    Page: ({ household }) => <ReceiptShortcut householdId={household.id} />,
  },
  {
    id: "reminder",
    icon: "bell",
    group: "device",
    title: "flows.reminder.title",
    Row: ReminderRow,
    Page: ({ household }) => <Reminder householdId={household.id} />,
  },
  { id: "language", group: "device", Row: LanguageRow },
  { id: "theme", group: "device", Row: ThemeRow },
  { id: "analytics", group: "device", Row: AnalyticsRow },
  { id: "install", group: "device", Row: InstallRow },
  {
    id: "households",
    icon: "home",
    group: "account",
    title: "household.yours",
    Row: HouseholdsRow,
    Page: HouseholdsPage,
  },
  {
    id: "delete-account",
    icon: "bin",
    group: "account",
    title: "household.deleteAccount.title",
    Row: DeleteAccountRow,
    Page: DeleteAccount,
  },
] as const satisfies readonly Section[];

type PageSection = Extract<(typeof SECTIONS)[number], { Page: unknown }>;
export type PageSectionId = PageSection["id"];

/** The sections with a page of their own, by id. */
export const PAGES = Object.fromEntries(
  SECTIONS.flatMap((entry) => ("Page" in entry ? [[entry.id, entry]] : [])),
) as Record<PageSectionId, PageSection>;

export function isPageSection(id: string): id is PageSectionId {
  return Object.hasOwn(PAGES, id);
}

const ROW =
  "pressable flex min-h-[64px] items-center gap-3 px-3.5 py-2 text-ink no-underline @max-xs:gap-1.5 @max-xs:px-2";

/** A section's icon, title and current state on the hub, opening its page under settings or
 * the page of its own elsewhere in the app. */
function HubLink({
  householdId,
  summary,
  count,
  ...target
}: { householdId: string; summary: ReactNode; count?: number } & (
  | { section: PageSectionId }
  | { to: "/h/$householdId/intelligence"; icon: IconName; title: ParseKeys }
)) {
  const { t } = useTranslation();
  const body = (title: ParseKeys) => (
    <>
      <SectionIcon name={"section" in target ? PAGES[target.section].icon : target.icon} />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold [overflow-wrap:anywhere]">{t(title)}</span>
        {summary && (
          <span className="block line-clamp-2 text-note font-semibold text-ink-2 [overflow-wrap:anywhere]">
            {summary}
          </span>
        )}
      </span>
      {count !== undefined && (
        <span className="rounded-full bg-chip px-2.5 py-1 text-note font-extrabold text-ink-3 tabular-nums">
          {count}
        </span>
      )}
      <Icon name="chevronRight" size={18} className="text-ink-2" />
    </>
  );
  return "section" in target ? (
    <Link
      to="/h/$householdId/settings/$section"
      params={{ householdId, section: target.section }}
      className={ROW}
    >
      {body(PAGES[target.section].title)}
    </Link>
  ) : (
    <Link to={target.to} params={{ householdId }} className={ROW}>
      {body(target.title)}
    </Link>
  );
}

const names = (items: readonly { name: string }[]) => items.map((item) => item.name).join(", ");

function MembersRow({ household }: Props) {
  return (
    <HubLink
      section="members"
      householdId={household.id}
      summary={names(household.members)}
      count={household.members.length}
    />
  );
}

function LocationsRow({ household }: Props) {
  return (
    <HubLink
      section="locations"
      householdId={household.id}
      summary={names(household.locations)}
      count={household.locations.length}
    />
  );
}

function ReceiptMailRow({ household }: Props) {
  const { t } = useTranslation();
  const mail = useOfferedReceiptMail(household.id);
  const { requests } = useForwardingRequests(household.id);
  if (!mail) return null;
  return (
    <HubLink
      section="receipt-mail"
      householdId={household.id}
      summary={
        requests.length > 0 ? (
          <span className="font-extrabold text-amber-ink">
            {t("household.hub.mailWaiting", { count: requests.length })}
          </span>
        ) : (
          t(household.getsReceiptMail ? "household.hub.mailOn" : "household.hub.mailOff")
        )
      }
    />
  );
}

function ReceiptShortcutRow({ household }: Props) {
  const { t } = useTranslation();
  return (
    <HubLink
      section="receipt-shortcut"
      householdId={household.id}
      summary={t("household.hub.shortcutSummary")}
    />
  );
}

function IntelligenceRow({ household }: Props) {
  const { t } = useTranslation();
  return (
    <HubLink
      to="/h/$householdId/intelligence"
      title="intelligence.title"
      householdId={household.id}
      icon="sparkle"
      summary={t("intelligence.settingsSummary")}
    />
  );
}

/** The household's schedule, and whether this device gets it. Reads the push state without asking. */
function ReminderRow({ household }: Props) {
  const { t } = useTranslation();
  const me = useMe().data;
  const member = me?.households.find((h) => h.id === household.id);
  const { state } = usePush(useData(), me?.id);
  const suffix = state === undefined ? "At" : state === "on" ? "On" : "Off";
  const summary =
    me &&
    member &&
    (member.notifyExpiry
      ? t(`household.hub.reminder${suffix}`, { time: me.digestTimes.join(", ") })
      : member.notifyCheck
        ? t(`household.hub.check${suffix}`, { time: me.digestTimes.join(", ") })
        : member.notifyFreezer
          ? t(`household.hub.freezer${suffix}`, { time: me.digestTimes.join(", ") })
          : t("household.hub.remindersOff"));
  return <HubLink section="reminder" householdId={household.id} summary={summary} />;
}

function HouseholdsRow({ household }: Props) {
  const households = useMe().data?.households;
  return (
    <HubLink
      section="households"
      householdId={household.id}
      summary={households && names(households)}
    />
  );
}

function DeleteAccountRow({ household }: Props) {
  const { t } = useTranslation();
  return (
    <HubLink
      section="delete-account"
      householdId={household.id}
      summary={t("household.deleteAccount.summary")}
    />
  );
}

function HouseholdsPage({ household }: Props) {
  return (
    <>
      <Households current={household} />
      <JoinWithCode />
      <Leave household={household} />
    </>
  );
}

function DeviceSetting({
  icon,
  label,
  children,
}: {
  icon: IconName;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[64px] flex-wrap items-center gap-3 px-3.5 py-2">
      <SectionIcon name={icon} />
      <span className="flex-auto text-base font-extrabold">{label}</span>
      <div className="w-44 @max-[22rem]:w-full">{children}</div>
    </div>
  );
}

function LanguageRow() {
  const { t } = useTranslation();
  return (
    <DeviceSetting icon="globe" label={t("household.language")}>
      <LanguagePicker />
    </DeviceSetting>
  );
}

function ThemeRow() {
  const { t } = useTranslation();
  const theme = useContext(ThemeContext);
  if (!theme) return null;
  const value = theme.dark ? "dark" : "light";
  return (
    <DeviceSetting icon={theme.dark ? "moon" : "sun"} label={t("household.theme")}>
      <Segmented
        label={t("household.theme")}
        value={value}
        onChange={(next) => {
          if (value !== next) theme.toggle();
        }}
        options={[
          { value: "light", label: t("household.light") },
          { value: "dark", label: t("household.dark") },
        ]}
      />
    </DeviceSetting>
  );
}

export function SectionIcon({ name }: { name: IconName }) {
  return (
    <span
      className={`flex size-10 shrink-0 items-center justify-center rounded-xl @max-[15rem]:hidden ${name === "bin" ? "bg-danger/10 text-danger-ink" : name === "mail" || name === "camera" || name === "bell" ? "bg-amber-fill/25 text-amber-ink" : "bg-brand-soft text-brand-ink"}`}
    >
      <Icon name={name} />
    </span>
  );
}
