import { Link } from "@tanstack/react-router";
import type { ParseKeys } from "i18next";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  useData,
  useForwardingRequests,
  useMcpTokens,
  useMe,
  useRemembered,
} from "../data/queries";
import { usePush } from "../pwa/push";
import { GuessMark } from "../ui/FixSheet";
import { Icon, type IconName } from "../ui/Icon";
import type { Household } from "../ui/model";
import { Households, Leave } from "./Households";
import { InstallRow } from "./InstallRow";
import { JoinWithCode } from "./JoinWithCode";
import { Locations } from "./Locations";
import { McpSettings } from "./McpSettings";
import { Members } from "./Members";
import { LanguagePicker } from "./parts";
import { ReceiptMail, useOfferedReceiptMail } from "./ReceiptMail";
import { Reminder } from "./Reminder";

export const GROUPS = ["household", "device", "account"] as const;
export type Group = (typeof GROUPS)[number];

type Props = { household: Household };

/** A settings section: its row on the hub and, for most, a page of its own under settings. */
type Section = { id: string; group: Group; Row: ComponentType<Props> } & (
  | { title: ParseKeys; Page: ComponentType<Props> }
  | { title?: never; Page?: never }
);

/** Every settings section in hub order. The hub and the section route read only this table. */
export const SECTIONS = [
  { id: "remembers", group: "household", Row: RemembersRow },
  {
    id: "members",
    group: "household",
    title: "household.members",
    Row: MembersRow,
    Page: Members,
  },
  {
    id: "locations",
    group: "household",
    title: "household.locations.title",
    Row: LocationsRow,
    Page: Locations,
  },
  {
    id: "receipt-mail",
    group: "household",
    title: "household.receiptMail.title",
    Row: ReceiptMailRow,
    Page: ({ household }) => <ReceiptMail householdId={household.id} />,
  },
  {
    id: "mcp",
    group: "household",
    title: "household.mcp.title",
    Row: McpRow,
    Page: ({ household }) => <McpSettings householdId={household.id} />,
  },
  {
    id: "reminder",
    group: "device",
    title: "flows.reminder.title",
    Row: ReminderRow,
    Page: ({ household }) => <Reminder householdId={household.id} />,
  },
  { id: "language", group: "device", Row: LanguageRow },
  { id: "install", group: "device", Row: InstallRow },
  {
    id: "households",
    group: "account",
    title: "household.yours",
    Row: HouseholdsRow,
    Page: HouseholdsPage,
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

const ROW = "pressable flex min-h-[64px] items-center gap-3 px-3.5 py-2 text-ink no-underline";

/** A section's icon, title and current state on the hub, opening its page under settings or
 * the page of its own elsewhere in the app. */
function HubLink({
  householdId,
  icon,
  summary,
  ...target
}: { householdId: string; icon: IconName; summary: ReactNode } & (
  | { section: PageSectionId }
  | { to: "/h/$householdId/remembers"; title: ParseKeys }
)) {
  const { t } = useTranslation();
  const body = (title: ParseKeys) => (
    <>
      <SectionIcon name={icon} />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold">{t(title)}</span>
        {summary && (
          <span className="block truncate text-[13px] font-semibold text-ink-2">{summary}</span>
        )}
      </span>
      <Icon name="chevronRight" className="text-ink-2" />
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
      icon="people"
      summary={names(household.members)}
    />
  );
}

function LocationsRow({ household }: Props) {
  return (
    <HubLink
      section="locations"
      householdId={household.id}
      icon="box"
      summary={names(household.locations)}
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
      icon="mail"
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

function McpRow({ household }: Props) {
  const { t } = useTranslation();
  const { tokens } = useMcpTokens(household.id);
  return (
    <HubLink
      section="mcp"
      householdId={household.id}
      icon="sparkle"
      summary={
        tokens.length > 0
          ? t("household.hub.mcpConnected", { count: tokens.length })
          : t("household.hub.mcpOff")
      }
    />
  );
}

/** How many links and learned shelf lives Speis remembers, and how many links are its unchecked
 * guesses. */
function RemembersRow({ household }: Props) {
  const { t } = useTranslation();
  const items = useRemembered(household.id);
  const remembered = items?.length ?? 0;
  const guessed =
    items?.filter((item) => item.kind !== "shelf_life" && !item.link.picked).length ?? 0;
  return (
    <HubLink
      to="/h/$householdId/remembers"
      title="remembers.title"
      householdId={household.id}
      icon="leaf"
      summary={
        remembered > 0 ? (
          <span className="inline-flex items-center gap-1.5 align-bottom">
            {t("remembers.summary", { count: remembered })}
            {guessed > 0 && (
              <>
                {" · "}
                <GuessMark />
                <span className="font-extrabold text-amber-ink">
                  {t("remembers.summaryGuessed", { count: guessed })}
                </span>
              </>
            )}
          </span>
        ) : (
          t("remembers.topics")
        )
      }
    />
  );
}

/** The household's schedule, and whether this device gets it. Reads the push state without asking. */
function ReminderRow({ household }: Props) {
  const { t } = useTranslation();
  const me = useMe().data;
  const member = me?.households.find((h) => h.id === household.id);
  const { state } = usePush(useData());
  const key =
    state === undefined
      ? "household.hub.reminderAt"
      : state === "on"
        ? "household.hub.reminderOn"
        : "household.hub.reminderOff";
  return (
    <HubLink
      section="reminder"
      householdId={household.id}
      icon="bell"
      summary={
        me &&
        member &&
        (member.notifyExpiry
          ? t(key, { time: me.digestTimes.join(", ") })
          : t("household.hub.expiryOff"))
      }
    />
  );
}

function HouseholdsRow({ household }: Props) {
  const households = useMe().data?.households;
  return (
    <HubLink
      section="households"
      householdId={household.id}
      icon="home"
      summary={households && names(households)}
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

/** Deutsch or English, switched in place: a page for two buttons would only add a tap. */
function LanguageRow() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-[64px] items-center gap-3 px-3.5 py-2">
      <SectionIcon name="globe" />
      <span className="min-w-0 flex-1 text-base font-extrabold">{t("household.language")}</span>
      <LanguagePicker />
    </div>
  );
}

function SectionIcon({ name }: { name: IconName }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
      <Icon name={name} />
    </span>
  );
}
