import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useUpdateMembership } from "../data/queries";
import { mayBeSaved } from "../ui/changes";
import { HomeIconBadge, HomeIconPicker } from "../ui/HomeIcon";
import { Icon } from "../ui/Icon";
import type { HomeIcon } from "../ui/model";
import { Sheet } from "../ui/Sheet";
import { useServerChange } from "./parts";

export function EditableHomeIcon({
  householdId,
  icon,
  homeName,
  ariaLabel,
  active = false,
}: {
  householdId: string;
  icon: HomeIcon;
  /** Which home the icon is for, where the page lists several. */
  homeName?: string;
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
        <Sheet title={t("household.pickIcon")} subtitle={homeName} onClose={() => setOpen(false)}>
          <HomeIconPicker
            value={icon}
            onChange={async (next) => {
              const state = await change(
                (t) => t("ended.change.icon"),
                () => updateMembership({ icon: next }),
              );
              if (mayBeSaved(state)) setOpen(false);
            }}
          />
        </Sheet>
      )}
    </>
  );
}
