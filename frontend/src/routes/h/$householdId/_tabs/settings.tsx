import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHousehold, useHouseholdAdmin, useMe } from "../../../../data/queries";
import { EditableHomeIcon } from "../../../../household/EditableHomeIcon";
import { useServerChange } from "../../../../household/parts";
import { type Group, SECTIONS } from "../../../../household/sections";
import { mayBeSaved } from "../../../../ui/changes";
import { Icon } from "../../../../ui/Icon";
import { nameIn } from "../../../../ui/messageName";
import { DEFAULT_HOME_ICON, type Household } from "../../../../ui/model";
import { NameForm } from "../../../../ui/NameForm";
import { Back, TabPage } from "../../../../ui/Page";
import { PageTitle, SectionTitle, SkeletonList } from "../../../../ui/parts";
import { useSignOut } from "../../../../ui/useSignOut";

export const Route = createFileRoute("/h/$householdId/_tabs/settings")({
  component: HouseholdSettings,
});

/** The household screen: the report, then one row per section in three groups. */
function HouseholdSettings() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const household = useHousehold(householdId).data;
  const { signOut: signOutAndForget, leaving } = useSignOut();
  const navigate = useNavigate();

  const signOut = async () => {
    if (await signOutAndForget()) await navigate({ to: "/login" });
  };

  return (
    <TabPage width="wide" className="@container">
      <div className="flex items-center gap-2.5 @max-xs:flex-wrap @max-xs:justify-between @max-xs:gap-x-1 @max-xs:[&_h1]:order-last @max-xs:[&_h1]:w-full @max-xs:[&_form]:basis-full @max-xs:[&_form>div]:flex-col">
        <Back householdId={householdId} to="/h/$householdId" label={t("recipes.backHome")} />
        {household ? (
          <Title household={household} />
        ) : (
          <PageTitle>{t("household.title")}</PageTitle>
        )}
      </div>

      {household ? (
        <div className="grid gap-4 md:grid-cols-2 md:items-start md:gap-6">
          <div className="flex min-w-0 flex-col gap-4">
            <Link
              to="/h/$householdId/waste"
              params={{ householdId }}
              className="pressable flex min-h-[56px] items-center gap-3 rounded-2xl border border-green-line/30 bg-panel px-4 @max-xs:gap-1.5 @max-xs:px-2 text-base font-extrabold text-ink no-underline"
            >
              <span className="flex size-10 shrink-0 items-center @max-[15rem]:hidden justify-center rounded-xl bg-brand-soft text-brand-ink">
                <Icon name="chart" />
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {t("flows.impact.settingsLink")}
              </span>
              <Icon name="chevronRight" className="text-ink-2" />
            </Link>
            <HubGroup group="household" household={household} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <HubGroup group="device" household={household} />
            <HubGroup group="account" household={household} />
          </div>
        </div>
      ) : (
        <SkeletonList />
      )}

      <button
        type="button"
        aria-busy={leaving}
        onClick={() => void signOut()}
        className="pressable aria-busy:opacity-50 flex min-h-12 items-center justify-center gap-2 surface-group md:self-end md:px-8 text-base font-extrabold text-ink"
      >
        <Icon name="logout" />
        {t("household.signOut")}
      </button>
    </TabPage>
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
      <div className="divide-y divide-divider overflow-hidden rounded-3xl border border-line bg-card">
        {SECTIONS.filter((entry) => entry.group === group).map((entry) => (
          <entry.Row key={entry.id} household={household} />
        ))}
      </div>
    </section>
  );
}

function Title({ household }: { household: Household }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const admin = useHouseholdAdmin(household.id);
  const change = useServerChange();
  const [renaming, setRenaming] = useState(false);
  const icon = me?.households.find((h) => h.id === household.id)?.icon ?? DEFAULT_HOME_ICON;
  if (renaming) {
    return (
      <NameForm
        label={t("household.nameLabel")}
        initial={household.name}
        submitLabel={t("common.save")}
        onCancel={() => setRenaming(false)}
        onSubmit={async (name) => {
          if (
            mayBeSaved(
              await change(
                (t) => t("ended.change.rename", { name: nameIn(household.name) }),
                () => admin.rename(name),
              ),
            )
          )
            setRenaming(false);
        }}
      />
    );
  }
  return (
    <div className="mx-1 flex min-w-0 items-center gap-2.5 @max-xs:contents">
      <EditableHomeIcon householdId={household.id} icon={icon} active />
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
