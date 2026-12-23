import { useLocation, useRouter } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMe, useMoveReceipt } from "../data/queries";
import { useServerChange } from "../household/parts";
import { HomeIconBadge } from "../ui/HomeIcon";
import type { HouseholdRef } from "../ui/model";
import { SheetToast, useDismissToast, useToast } from "../ui/toast";
import { Sheet } from "./FoodSearch";
import { parkableReceipt, type ReceiptReview } from "./receipt";

declare module "@tanstack/react-router" {
  interface HistoryState {
    movedReceipt?: { id: string; from: string; to: string };
  }
}

export type PreviousReview = {
  householdId: string;
  id: string;
  review: ReceiptReview;
  restore: boolean;
};

type Move = { id: string; review?: ReceiptReview } | { id: undefined; review: ReceiptReview };

export function useReceiptMoves(
  householdId: string,
  previousReview: RefObject<PreviousReview | null>,
  onLeaveReview: () => void,
  staged: boolean,
) {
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
          await move(to.id, from, { id });
          const original = previousReview.current;
          if (original && original.id === id && original.householdId === from)
            original.restore = true;
          if (reviewing) await openReview(from, id);
          toast({ message: t("add.waiting.movedBack") });
        }).finally(() => setBusy(false));
      },
    });
  };
  const onRead = (id?: string) => {
    const original = previousReview.current;
    if (original?.restore && original.householdId === householdId && original.id === id) {
      previousReview.current = null;
      return original.review;
    }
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
        const source =
          picker.id !== undefined
            ? { id: picker.id, lines: picker.review && parkableReceipt(picker.review).lines }
            : parkableReceipt(picker.review);
        const saved = await move(householdId, to.id, source);
        if (picker.review) {
          // Pending food creations belong only to the source. Never send their commands across.
          previousReview.current = {
            householdId,
            id: saved.id,
            review: picker.review,
            restore: false,
          };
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
      {picker.review && <p className="text-sm font-bold text-ink-2">{t("add.waiting.moveHint")}</p>}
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
    open: (request: Move) => {
      clearUndo();
      setPicker(request);
    },
  };
}
