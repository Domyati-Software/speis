import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { usePendingCount, useSpeis } from "../data/queries";
import { Icon } from "./Icon";
import { useOnline } from "./useOnline";

/** Inline status reserves a row, so skip brief writes and let the offline strip carry the count. */
export function SyncStatus({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const online = useOnline();
  const count = usePendingCount();
  const { sync } = useSpeis();
  const failed = useSyncExternalStore(sync.subscribe, sync.storageFailed, sync.storageFailed);
  const waiting = online && count > 0;
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!inline || !waiting) {
      setDelayed(false);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), 1000);
    return () => clearTimeout(timer);
  }, [inline, waiting]);

  const showCount = inline ? waiting && delayed : count > 0;
  return (
    <>
      {!online && (
        <output className="mx-auto flex min-h-[calc(34px+env(safe-area-inset-top))] w-full max-w-md shrink-0 items-center justify-center gap-2 bg-offline px-2 pt-[env(safe-area-inset-top)] text-center text-note font-extrabold text-offline-ink">
          <Icon name="wifiOff" size={16} />
          {count > 0 ? t("flows.offline.pending", { count }) : t("flows.offline.none")}
        </output>
      )}
      {(failed || showCount) && (
        <div
          className={
            inline
              ? "shrink-0 self-center first:mt-[env(safe-area-inset-top)]"
              : "pointer-events-none fixed inset-x-0 bottom-[calc(var(--sync-offset,104px)+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-md justify-end px-3"
          }
        >
          <output className="inline-flex min-h-7 items-center gap-1.5 whitespace-nowrap rounded-full max-[20rem]:rounded-3xl max-[20rem]:py-1 max-[20rem]:whitespace-normal bg-chip px-2.5 text-xs font-extrabold text-chip-ink shadow-[0_1px_3px_rgba(30,38,33,.14)]">
            <Icon name="cloudUp" size={15} />
            {failed ? t("sync.storageFailed") : t("sync.waiting", { count })}
          </output>
        </div>
      )}
    </>
  );
}
