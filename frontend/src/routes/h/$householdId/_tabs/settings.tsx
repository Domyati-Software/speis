import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHousehold, useHouseholdAdmin, useSignOut } from "../../../../data/queries";
import { useServerChange } from "../../../../household/parts";
import {
  GROUPS,
  type Group,
  SECTIONS,
  type Section,
  SectionIcon,
} from "../../../../household/sections";
import { ThisMonth } from "../../../../household/ThisMonth";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";
import type { Household } from "../../../../ui/model";
import { NameForm } from "../../../../ui/NameForm";
import { PageTitle, SectionTitle, SkeletonList } from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/settings")({
  component: HouseholdSettings,
});

/** The household screen: this month's numbers, then one row per section in three groups. */
function HouseholdSettings() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const household = useHousehold(householdId).data;
  const signOutAndForget = useSignOut();
  const navigate = useNavigate();

  const signOut = async () => {
    await signOutAndForget();
    await navigate({ to: "/login" });
  };

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2.5">
        <BackHome householdId={householdId} />
        {household ? (
          <Title household={household} />
        ) : (
          <PageTitle>{t("household.title")}</PageTitle>
        )}
      </div>

      {household ? (
        <>
          <ThisMonth household={household} />
          {GROUPS.map((group) => (
            <HubGroup key={group} group={group} household={household} />
          ))}
        </>
      ) : (
        <SkeletonList />
      )}

      <button
        type="button"
        onClick={() => void signOut()}
        className="pressable flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-ink"
      >
        <Icon name="logout" />
        {t("household.signOut")}
      </button>
    </div>
  );
}

function HubGroup({ group, household }: { group: Group; household: Household }) {
  const { t } = useTranslation();
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1.5">
      <SectionTitle>
        <span id={heading}>{t(`household.hub.${group}`)}</span>
      </SectionTitle>
      <div className="divide-y divide-divider overflow-hidden rounded-2xl bg-card">
        {SECTIONS.filter((entry) => entry.group === group).map((entry) => (
          <HubEntry key={entry.id} entry={entry} household={household} />
        ))}
      </div>
    </section>
  );
}

function HubEntry({ entry, household }: { entry: Section; household: Household }) {
  return entry.kind === "inline" ? <entry.Row /> : <HubRow entry={entry} household={household} />;
}

/** A section's icon, title and current state, opening its page. */
function HubRow({
  entry,
  household,
}: {
  entry: Exclude<Section, { kind: "inline" }>;
  household: Household;
}) {
  const { t } = useTranslation();
  const row = entry.useRow(household);
  if (!row) return null;
  const body = (
    <>
      <SectionIcon name={entry.icon} />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold">{t(entry.title)}</span>
        {row.summary && (
          <span className="block truncate text-[13px] font-semibold text-ink-2">{row.summary}</span>
        )}
      </span>
      <Icon name="chevronRight" className="text-ink-2" />
    </>
  );
  const className =
    "pressable flex min-h-[64px] items-center gap-3 px-3.5 py-2 text-ink no-underline";
  return entry.kind === "page" ? (
    <Link
      to="/h/$householdId/settings/$section"
      params={{ householdId: household.id, section: entry.id }}
      className={className}
    >
      {body}
    </Link>
  ) : (
    <Link to={entry.to} params={{ householdId: household.id }} className={className}>
      {body}
    </Link>
  );
}

function Title({ household }: { household: Household }) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const change = useServerChange();
  const [renaming, setRenaming] = useState(false);
  if (renaming) {
    return (
      <NameForm
        label={t("household.nameLabel")}
        initial={household.name}
        submitLabel={t("common.save")}
        onCancel={() => setRenaming(false)}
        onSubmit={async (name) => {
          if (await change(() => admin.rename(name))) setRenaming(false);
        }}
      />
    );
  }
  return (
    <div className="mx-1 flex items-center gap-2">
      <PageTitle>{household.name}</PageTitle>
      {household.role === "owner" && (
        <button
          type="button"
          onClick={() => setRenaming(true)}
          aria-label={t("household.renameLabel")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="pencil" size={20} />
        </button>
      )}
    </div>
  );
}
