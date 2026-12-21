import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

/** A miniature of the three connected actions in Shortcuts. The guide spells them out. */
export function ShortcutPreview() {
  const { t } = useTranslation();
  const actions = [
    {
      icon: "camera",
      tile: "peach",
      label: t("household.receiptShortcut.actions.photo"),
      value: null,
    },
    {
      icon: "sparkle",
      tile: "lilac",
      label: t("household.receiptShortcut.actions.model"),
      value: "Text",
    },
    {
      icon: "globe",
      tile: "green",
      label: t("household.receiptShortcut.actions.send"),
      value: "POST",
    },
  ] as const;
  return (
    <div
      aria-hidden="true"
      className="relative isolate mx-auto grid w-full grid-cols-1 max-w-[21rem] gap-2.5 before:absolute before:inset-y-4 before:left-[24px] before:-z-10 before:w-0.5 before:bg-ink-2/30"
    >
      {actions.map(({ icon, tile, label, value }) => (
        <div
          key={icon}
          data-tile={tile}
          className="flex items-center gap-2 rounded-[14px] border border-line bg-card py-2 px-[10px] text-[13px] font-extrabold leading-tight text-ink shadow-[0_2px_4px_rgb(30_50_35/0.06)]"
        >
          <span className="grid size-[28px] shrink-0 place-items-center rounded-lg bg-[var(--tb)] text-[var(--tf)]">
            <Icon name={icon} size={18} />
          </span>
          <span className="[overflow-wrap:anywhere]">{label}</span>
          {value ? (
            <span className="ml-auto shrink-0 whitespace-nowrap rounded-md bg-[var(--tb)] px-[7px] py-1 text-[11px] text-[var(--tf)]">
              {value}
            </span>
          ) : (
            <span className="ml-auto grid size-[28px] shrink-0 rotate-6 place-items-center rounded-md bg-[var(--tb)] text-[var(--tf)]">
              <Icon name="receipt" size={20} />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
