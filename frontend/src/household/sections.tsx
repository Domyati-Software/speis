import type { ParseKeys } from "i18next";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  useData,
  useForwardingRequests,
  useMe,
  useReceiptAddress,
  useRememberedLinks,
  useSetLanguage,
} from "../data/queries";
import { usePush } from "../pwa/push";
import { GuessMark } from "../ui/FixSheet";
import { Icon, type IconName } from "../ui/Icon";
import type { Household, Language } from "../ui/model";
import { Segmented, useLanguage } from "../ui/parts";
import { Households, Leave } from "./Households";
import { InstallRow } from "./InstallRow";
import { JoinWithCode } from "./JoinWithCode";
import { Locations } from "./Locations";
import { Members } from "./Members";
import { useServerChange } from "./parts";
import { ReceiptMail } from "./ReceiptMail";
import { Reminder } from "./Reminder";

export const GROUPS = ["household", "device", "account"] as const;
export type Group = (typeof GROUPS)[number];

type Props = { household: Household };

/** What a hub row says under its title, or null when the section is not offered here. */
type UseRow = (household: Household) => { summary: ReactNode } | null;

type Placed = { id: string; group: Group };
type Row = Placed & { icon: IconName; title: ParseKeys; useRow: UseRow };

/** A row on the hub that opens the section's own page under settings. */
type PageEntry = Row & { kind: "page"; Page: ComponentType<Props> };
/** A row on the hub that opens a page of its own elsewhere in the app. */
type LinkEntry = Row & { kind: "link"; to: "/h/$householdId/remembers" };
/** A control so small it sits on the hub itself, drawing its own row. */
type InlineEntry = Placed & { kind: "inline"; Row: ComponentType };
type Entry = PageEntry | LinkEntry | InlineEntry;

const names = (items: readonly { name: string }[]) => items.map((item) => item.name).join(", ");

/** Every settings section in hub order. The hub and the section route read only this table. */
export const SECTIONS = [
  {
    id: "members",
    group: "household",
    icon: "people",
    title: "household.members",
    kind: "page",
    useRow: (household) => ({ summary: names(household.members) }),
    Page: Members,
  },
  {
    id: "locations",
    group: "household",
    icon: "box",
    title: "household.locations.title",
    kind: "page",
    useRow: (household) => ({ summary: names(household.locations) }),
    Page: Locations,
  },
  {
    id: "receipt-mail",
    group: "household",
    icon: "mail",
    title: "household.receiptMail.title",
    kind: "page",
    useRow: useReceiptMailRow,
    Page: ({ household }) => <ReceiptMail householdId={household.id} />,
  },
  {
    id: "remembers",
    group: "household",
    icon: "barcode",
    title: "remembers.title",
    kind: "link",
    to: "/h/$householdId/remembers",
    useRow: useRemembersRow,
  },
  {
    id: "reminder",
    group: "device",
    icon: "bell",
    title: "flows.reminder.title",
    kind: "page",
    useRow: useReminderRow,
    Page: ({ household }) => <Reminder householdId={household.id} />,
  },
  {
    id: "language",
    group: "device",
    kind: "inline",
    Row: LanguageRow,
  },
  {
    id: "install",
    group: "device",
    kind: "inline",
    Row: InstallRow,
  },
  {
    id: "households",
    group: "account",
    icon: "home",
    title: "household.yours",
    kind: "page",
    useRow: useHouseholdsRow,
    Page: HouseholdsPage,
  },
] as const satisfies readonly Entry[];

export type Section = (typeof SECTIONS)[number];
export type PageSectionId = Extract<Section, { kind: "page" }>["id"];

export function isPageSection(id: string): id is PageSectionId {
  return SECTIONS.some((entry) => entry.kind === "page" && entry.id === id);
}

export function pageSection(id: PageSectionId): PageEntry {
  const entry = SECTIONS.find((candidate) => candidate.id === id);
  if (entry?.kind !== "page") throw new Error(`No settings page ${id}`);
  return entry;
}

function useReceiptMailRow(household: Household) {
  const { t } = useTranslation();
  const email = useMe().data?.email;
  const { address } = useReceiptAddress(household.id);
  const { requests } = useForwardingRequests(household.id);
  // The same rule that hides the section: receipts by email is off on this server.
  if (!address || !email) return null;
  if (requests.length > 0) {
    return {
      summary: (
        <span className="font-extrabold text-amber-ink">
          {t("household.hub.mailWaiting", { count: requests.length })}
        </span>
      ),
    };
  }
  return {
    summary: t(household.getsReceiptMail ? "household.hub.mailOn" : "household.hub.mailOff"),
  };
}

/** How many links Speis remembers, and how many of them are its unchecked guesses. */
function useRemembersRow(household: Household) {
  const { t } = useTranslation();
  const links = useRememberedLinks(household.id);
  if (!links || links.length === 0) return { summary: null };
  const guessed = links.filter((link) => !link.picked).length;
  return {
    summary: (
      <span className="inline-flex items-center gap-1.5 align-bottom">
        {t("remembers.summary", { count: links.length })}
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
    ),
  };
}

/** The daily time, and whether this device gets it. Reads the push state without asking. */
function useReminderRow(_household: Household) {
  const { t } = useTranslation();
  const time = useMe().data?.digestTime;
  const { state } = usePush(useData());
  if (!time) return { summary: null };
  const key =
    state === undefined
      ? "household.hub.reminderAt"
      : state === "on"
        ? "household.hub.reminderOn"
        : "household.hub.reminderOff";
  return { summary: t(key, { time }) };
}

function useHouseholdsRow(_household: Household) {
  const households = useMe().data?.households;
  return { summary: households ? names(households) : null };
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
  const { t, i18n } = useTranslation();
  const language = useLanguage();
  const setLanguage = useSetLanguage();
  const change = useServerChange();
  const choose = (next: Language) => {
    const previous = language;
    void i18n.changeLanguage(next);
    void change(() => setLanguage.mutateAsync(next)).then((ok) => {
      if (!ok) void i18n.changeLanguage(previous);
    });
  };
  return (
    <div className="flex min-h-[64px] items-center gap-3 px-3.5 py-2">
      <SectionIcon name="globe" />
      <span className="min-w-0 flex-1 text-base font-extrabold">{t("household.language")}</span>
      <div className="w-44 shrink-0">
        <Segmented
          label={t("household.language")}
          value={language}
          onChange={choose}
          options={[
            { value: "de", label: "Deutsch" },
            { value: "en", label: "English" },
          ]}
        />
      </div>
    </div>
  );
}

export function SectionIcon({ name }: { name: IconName }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
      <Icon name={name} />
    </span>
  );
}
