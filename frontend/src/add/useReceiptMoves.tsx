import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMe, useMoveReceipt } from "../data/queries";
import type { ApiParkReceipt } from "../data/speis";
import { useServerChange } from "../household/parts";
import { HomeIconBadge } from "../ui/HomeIcon";
import type { HouseholdRef } from "../ui/model";
import { SheetToast, useDismissToast, useToast } from "../ui/toast";
import { Sheet } from "./FoodSearch";

declare module "@tanstack/react-router" {
  interface HistoryState {
    movedReceipt?: { id: string; from: string; to: string };
  }
}

type Move = { source: string | ApiParkReceipt; reviewing: boolean };

export function useReceiptMoves(householdId: string, onLeaveReview: () => void, staged: boolean) {
  const { t } = useTranslation();
  const homes = useMe().data?.households ?? [];
  const home = homes.find((h) => h.id === householdId);
  const destinations = homes.filter((h) => h.id !== householdId);
  const [picker, setPicker] = useState<Move | null>(null);
  const [busy, setBusy] = useState(false);
  const move = useMoveReceipt();
  const change = useServerChange();
  const router = useRouter();
  const toast = useToast();
  const dismiss = useDismissToast();
  const incoming = useLocation({ select: (l) => l.state.movedReceipt });
  const arrival = useRef(incoming);
  const undoKey = useRef<string | null>(null);
  const clearUndo = () => {
    if (undoKey.current) dismiss(undoKey.current);
    undoKey.current = null;
  };
  useEffect(
    () => () => {
      if (undoKey.current) dismiss(undoKey.current);
    },
    [dismiss],
  );

  const openReview = (to: string, id: string, from?: string) =>
    router.navigate({
      to: "/h/$householdId/add",
      params: { householdId: to },
      search: { receipt: id },
      state: from ? { movedReceipt: { id, from, to } } : {},
      replace: true,
      ignoreBlocker: true,
    });
  const offerUndo = (from: string, to: HouseholdRef, id: string, reviewing: boolean) => {
    undoKey.current = `move-${id}`;
    toast({
      commandId: undoKey.current,
      message: t("add.waiting.moved", { name: to.name }),
      undo: () => {
        setBusy(true);
        void change(async () => {
          await move(to.id, from, id);
          if (reviewing) await openReview(from, id);
          toast({ message: t("add.waiting.movedBack") });
        }).finally(() => setBusy(false));
      },
    });
  };
  const onRead = (id?: string) => {
    const previous = arrival.current;
    arrival.current = undefined;
    if (home && previous && previous.to === householdId && previous.id === id)
      offerUndo(previous.from, home, id, true);
  };
  const choose = async (to: HouseholdRef) => {
    if (!picker || busy) return;
    setBusy(true);
    try {
      await change(async () => {
        const saved = await move(householdId, to.id, picker.source);
        if (picker.reviewing) {
          onLeaveReview();
          // Keep unsaved basket items in their own household.
          if (!staged) {
            await openReview(to.id, saved.id, householdId);
            return;
          }
        }
        setPicker(null);
        offerUndo(householdId, to, saved.id, false);
      });
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return false;
    setPicker(null);
    return true;
  };
  const sheet = picker && (
    <Sheet label={t("add.waiting.moveTitle")} onClose={close} above={<SheetToast />}>
      <h2 className="text-xl font-extrabold">{t("add.waiting.moveTitle")}</h2>
      {picker.reviewing && (
        <p className="text-sm font-bold text-ink-2">{t("add.waiting.moveHint")}</p>
      )}
      <div className="min-h-0 overflow-y-auto rounded-2xl bg-card">
        {destinations.map((h) => (
          <button
            type="button"
            className="pressable flex min-h-14 w-full items-center gap-3 px-4 text-left font-extrabold disabled:opacity-50"
            key={h.id}
            disabled={busy}
            onClick={() => void choose(h)}
          >
            <HomeIconBadge icon={h.icon} size="md" />
            <span className="min-w-0 break-words">{h.name}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={close}
        className="pressable min-h-12 font-extrabold text-brand-ink"
      >
        {t("common.cancel")}
      </button>
    </Sheet>
  );
  return {
    sheet,
    busy,
    clearUndo,
    onRead,
    home: destinations.length ? home : undefined,
    open: (source: Move["source"], reviewing: boolean) => {
      clearUndo();
      setPicker({ source, reviewing });
    },
  };
}
