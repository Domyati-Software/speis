import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../../../../add/FoodSearch";
import {
  useHousehold,
  useHouseholdAdmin,
  useSignOut,
  useUpdateMembership,
} from "../../../../data/queries";
import { useServerChange } from "../../../../household/parts";
import { GROUPS, type Group, SECTIONS } from "../../../../household/sections";
import { ThisMonth } from "../../../../household/ThisMonth";
import { HomeIconBadge, HomeIconPicker } from "../../../../ui/HomeBubble";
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
          <entry.Row key={entry.id} household={household} />
        ))}
      </div>
    </section>
  );
}

function Title({ household }: { household: Household }) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const updateMembership = useUpdateMembership(household.id);
  const change = useServerChange();
  const [renaming, setRenaming] = useState(false);
  const [pickingIcon, setPickingIcon] = useState(false);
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
    <div className="mx-1 flex items-center gap-2.5">
      <button
        type="button"
        onClick={() => setPickingIcon(true)}
        aria-label={t("household.changeIcon")}
        className="pressable relative shrink-0 rounded-full"
      >
        <HomeIconBadge icon={household.icon} size="md" active />
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full bg-card text-ink-2 ring-1 ring-line"
        >
          <Icon name="pencil" size={11} />
        </span>
      </button>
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
      {pickingIcon && (
        <Sheet label={t("household.pickIcon")} onClose={() => setPickingIcon(false)}>
          <h2 className="m-0 px-1 text-lg font-extrabold text-ink">{t("household.pickIcon")}</h2>
          <HomeIconPicker
            value={household.icon}
            onChange={(icon) => {
              void change(async () => {
                await updateMembership({ icon });
                setPickingIcon(false);
              });
            }}
          />
        </Sheet>
      )}
    </div>
  );
}
