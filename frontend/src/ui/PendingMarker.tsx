import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePendingCount, useSpeis } from "../data/queries";
import { Icon } from "./Icon";
import { useOnline } from "./OfflineBanner";

/** Shows while changes wait in the outbox for the server, for example while offline. */
export function PendingMarker({
  className = "",
  unpacking = false,
}: {
  className?: string;
  unpacking?: boolean;
}) {
  const { t } = useTranslation();
  const count = usePendingCount();
  const { sync } = useSpeis();
  const failed = useSyncExternalStore(sync.subscribe, sync.storageFailed, sync.storageFailed);
  const online = useOnline();
  // In Unpack this takes up a row. Skip brief saves and let the offline strip show its count.
  const pending = unpacking && online && count > 0;
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!pending) {
      setDelayed(false);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), 1000);
    return () => clearTimeout(timer);
  }, [pending]);
  if (!failed && (unpacking ? !pending || !delayed : count === 0)) return null;
  return (
    <output
      className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full bg-chip px-2.5 text-xs font-extrabold text-chip-ink shadow-[0_1px_3px_rgba(30,38,33,.14)] ${className}`}
    >
      <Icon name="cloudUp" size={15} />
      {failed ? t("sync.storageFailed") : t("sync.waiting", { count })}
    </output>
  );
}
