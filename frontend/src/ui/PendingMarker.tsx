import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePendingCount, useSpeis } from "../data/queries";
import { Icon } from "./Icon";

/** Shows while changes wait in the outbox for the server, for example while offline. */
export function PendingMarker({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const count = usePendingCount();
  const { sync } = useSpeis();
  const failed = useSyncExternalStore(sync.subscribe, sync.storageFailed, sync.storageFailed);
  if (count === 0 && !failed) return null;
  return (
    <output
      className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-chip px-2.5 text-xs font-extrabold text-chip-ink shadow-[0_1px_3px_rgba(30,38,33,.14)] ${className}`}
    >
      <Icon name="cloudUp" size={15} />
      {failed ? t("sync.storageFailed") : t("sync.waiting", { count })}
    </output>
  );
}
