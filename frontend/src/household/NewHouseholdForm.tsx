import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMyHouseholds } from "../data/queries";
import { firstUnusedHomeIcon, HomeIconPicker } from "../ui/HomeIcon";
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
  onCreated?: () => void;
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
          let id = "";
          const created = await change(async () => {
            id = await mine.create(name, icon);
          });
          if (!created) return;
          onCreated?.();
          await router.navigate({ to: "/h/$householdId", params: { householdId: id } });
        }}
      />
    </div>
  );
}
