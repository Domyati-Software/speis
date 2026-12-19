import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useUpdateMembership } from "../data/queries";
import { HomeIconBadge, HomeIconPicker } from "../ui/HomeIcon";
import { Icon } from "../ui/Icon";
import type { HomeIcon } from "../ui/model";
import { useServerChange } from "./parts";

export function EditableHomeIcon({
  householdId,
  icon,
  sheetTitle,
  ariaLabel,
  active = false,
}: {
  householdId: string;
  icon: HomeIcon;
  sheetTitle: string;
  ariaLabel?: string;
  active?: boolean;
}) {
  const { t } = useTranslation();
  const updateMembership = useUpdateMembership(householdId);
  const change = useServerChange();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={ariaLabel ?? t("household.changeIcon")}
        className="pressable relative shrink-0 rounded-full"
      >
        <HomeIconBadge icon={icon} size="md" active={active} />
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full bg-card text-ink-2 ring-1 ring-line"
        >
          <Icon name="pencil" size={11} />
        </span>
      </button>
      {open && (
        <Sheet label={t("household.pickIcon")} onClose={() => setOpen(false)}>
          <h2 className="m-0 px-1 text-lg font-extrabold text-ink">{sheetTitle}</h2>
          <HomeIconPicker
            value={icon}
            onChange={(next) => {
              void change(async () => {
                await updateMembership({ icon: next });
                setOpen(false);
              });
            }}
          />
        </Sheet>
      )}
    </>
  );
}
