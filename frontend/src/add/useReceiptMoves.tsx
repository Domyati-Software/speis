import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keys, useData, useMe } from "../data/queries";
import { useServerChange } from "../household/parts";
import { mayBeSaved } from "../ui/changes";
import { HomeIconBadge } from "../ui/HomeIcon";
import { nameIn } from "../ui/messageName";
import type { HouseholdRef } from "../ui/model";
import { Sheet } from "../ui/Sheet";
import { useToasts } from "../ui/toast";
import { moveLines, type ReceiptReview } from "./receipt";

export type PreviousReview = {
  householdId: string;
  id: string;
  review: ReceiptReview;
  destination: string | null;
};

/** `openedByHand` names the items added by hand that the receipt had when its review was opened, so
 * the server can refuse a review that no longer knows them. */
type Move = { id: string; reviewed?: { review: ReceiptReview; openedByHand: string[] } };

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
  const data = useData();
  const client = useQueryClient();
  const move = async (from: string, to: string, { id, reviewed }: Move) => {
    try {
      await data.moveWaitingReceipt(
        from,
        id,
        to,
        reviewed && {
          lines: moveLines(reviewed.review),
          opened_by_hand: reviewed.openedByHand,
        },
      );
    } finally {
      // A lost response can still mean the server committed the move.
      for (const home of [from, to])
        void client.invalidateQueries({ queryKey: keys.waitingReceipts(home) });
    }
  };

  const change = useServerChange();
  const router = useRouter();
  const { show: toast, dismissCommand: dismiss } = useToasts();
  const undoKey = useRef<string | null>(null);
  const clearUndo = () => {
    if (undoKey.current) dismiss(undoKey.current);
    undoKey.current = null;
    previousReview.current = null;
  };
  useEffect(
    () => () => {
      if (undoKey.current) dismiss(undoKey.current);
    },
    [dismiss],
  );

  const openReview = (to: string, id: string) =>
    router.navigate({
      to: "/h/$householdId/add",
      params: { householdId: to },
      search: { receipt: id },
      replace: true,
      ignoreBlocker: true,
    });
  const moveBack = async (from: string, to: HouseholdRef, id: string, reviewing: boolean) => {
    setBusy(true);
    const { kind } = await change(
      (t) => t("ended.change.receiptBack"),
      () => move(to.id, from, { id }),
    );
    if (kind === "saved") {
      const original = previousReview.current;
      if (original && original.id === id && original.householdId === from)
        original.destination = null;
      if (reviewing) await openReview(from, id);
      toast({ message: t("add.waiting.movedBack") });
    }
    setBusy(false);
  };
  const offerUndo = (from: string, to: HouseholdRef, id: string, reviewing: boolean) => {
    undoKey.current = `move-${id}`;
    toast({
      commandId: undoKey.current,
      message: t("add.waiting.moved", { name: nameIn(to.name) }),
      undo: () => {
        void moveBack(from, to, id, reviewing);
      },
    });
  };
  const onRead = (id: string | null) => {
    const original = previousReview.current;
    if (
      original?.destination === null &&
      original.householdId === householdId &&
      original.id === id
    ) {
      previousReview.current = null;
      return original.review;
    }
    if (home && original?.destination === householdId && original.id === id)
      offerUndo(original.householdId, home, id, true);
  };
  const choose = async (to: HouseholdRef) => {
    if (!picker || busy) return;
    setBusy(true);
    const state = await change(
      (t) => t("ended.change.receiptMove", { name: nameIn(to.name) }),
      () => move(householdId, to.id, picker),
    );
    if (state.kind === "saved" && picker.reviewed) {
      // Pending food creations belong only to the source. Never send their commands across.
      previousReview.current = {
        householdId,
        id: picker.id,
        review: picker.reviewed.review,
        destination: to.id,
      };
      // Keep unsaved basket items in their own household.
      if (staged) onLeaveReview();
      else await openReview(to.id, picker.id);
    }
    setBusy(false);
    if (mayBeSaved(state)) setPicker(null);
    if (state.kind === "saved" && (staged || !picker.reviewed))
      offerUndo(householdId, to, picker.id, false);
  };
  const close = () => {
    if (busy) return false;
    setPicker(null);
    return true;
  };
  const sheet = picker && (
    <Sheet title={t("add.waiting.moveTitle")} onClose={close} toasts>
      {picker.reviewed && (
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
    </Sheet>
  );
  return {
    sheet,
    clearUndo,
    onRead,
    home: destinations.length ? home : undefined,
    open: (request: Move) => {
      clearUndo();
      setPicker(request);
    },
  };
}
