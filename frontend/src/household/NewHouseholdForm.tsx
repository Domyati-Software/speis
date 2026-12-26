import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMyHouseholds } from "../data/queries";
import { mayBeSaved } from "../ui/changes";
import { firstUnusedHomeIcon, HomeIconPicker } from "../ui/HomeIcon";
import { nameIn } from "../ui/messageName";
import type { HomeIcon } from "../ui/model";
import { NameForm } from "../ui/NameForm";
import { useServerChange } from "./parts";

export function NewHouseholdForm({
  usedIcons,
  onCancel,
  onCreated,
}: {
  usedIcons: readonly HomeIcon[];
  onCancel: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const mine = useMyHouseholds();
  const change = useServerChange();
  const router = useRouter();
  const [icon, setIcon] = useState<HomeIcon>(() => firstUnusedHomeIcon(usedIcons));

  return (
    <div className="flex flex-col gap-3">
      <HomeIconPicker value={icon} onChange={setIcon} compact />
      <NameForm
        label={t("household.newName")}
        placeholder={t("household.newPlaceholder")}
        submitLabel={t("household.create")}
        onCancel={onCancel}
        onSubmit={async (name) => {
          let householdId = "";
          const state = await change(
            (t) => t("ended.change.create", { name: nameIn(name) }),
            async () => {
              householdId = await mine.create(name, icon);
            },
          );
          if (mayBeSaved(state)) onCreated();
          if (state.kind === "saved")
            await router.navigate({ to: "/h/$householdId", params: { householdId } });
        }}
      />
    </div>
  );
}
