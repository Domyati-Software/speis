import { useBlocker } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReviewCapture, useThrowAwayReceipt } from "../data/queries";
import type { Command } from "../data/speis";
import type { Receipt, ScanResult } from "../ui/model";
import { useSaveNow, useToast } from "../ui/toast";
import { LeaveReceiptSheet } from "./AddPage";
import { useReceiptSteps } from "./firstReceipt";
import { ReceiptList } from "./ReceiptList";
import { throwAwayWords } from "./ReceiptStores";
import {
  commitReceipt,
  type ReceiptEvent,
  type ReceiptReview,
  receipt,
  receiptReview,
  reviewedLines,
} from "./receipt";
import type { SessionEntry, UnpackContext } from "./unpack";
import type { useReceiptMoves } from "./useReceiptMoves";

/**
 * The review of a receipt that was just read or opened, until it is added or closed. A waiting
 * receipt stays saved on the server, so closing loses only the changes made here.
 */
export function ReceiptReviewScreen({
  read,
  moves,
  original,
  context,
  householdId,
  totalAdded,
  resolveBarcode,
  hasStaged,
  onAdd,
  onClose,
}: {
  read: Receipt;
  moves: Pick<ReturnType<typeof useReceiptMoves>, "home" | "open">;
  original?: ReceiptReview;
  context: UnpackContext;
  householdId: string;
  /** What the household has tracked so far, which says whether this can be its first receipt. */
  totalAdded: number | null | undefined;
  resolveBarcode: (code: string) => Promise<ScanResult>;
  /** Leaving the page would lose a staged basket. */
  hasStaged: () => boolean;
  onAdd: (entries: SessionEntry[], commands: Command[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const throwAwayReceipt = useThrowAwayReceipt(householdId);
  const reviewCapture = useReviewCapture(householdId);
  const saveNow = useSaveNow();
  const steps = useReceiptSteps(householdId, totalAdded);
  const [review, setReview] = useState(() => {
    const current = receiptReview(read, context);
    return original
      ? {
          ...original,
          linked: current.linked,
          captureId: current.captureId,
          waitingId: current.waitingId,
        }
      : current;
  });
  const [edited, setEdited] = useState(!!original?.pendingCreates?.length);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const added = useRef(false);
  const blocker = useBlocker({
    withResolver: true,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
  });
  const asking = confirmingClose || blocker.status === "blocked";
  const { waitingId, captureId } = review;

  const edit = (event: ReceiptEvent) => {
    setReview((current) => receipt(current, event, context));
    setEdited(true);
  };

  const add = () => {
    if (added.current) return;
    added.current = true;
    const { entries, send } = commitReceipt(review, context);
    if (captureId) reviewCapture(captureId, reviewedLines(review));
    onAdd(entries, send);
  };

  const keepReviewing = () => {
    setConfirmingClose(false);
    blocker.reset?.();
  };

  /** Leaves the page if that was asked, which closes the review too: closing it first would step
   * back in the history. A staged basket would be lost by leaving: stay, and the next try asks. */
  const finish = () => {
    if (blocker.status === "blocked" && !hasStaged()) return blocker.proceed();
    blocker.reset?.();
    onClose();
  };

  const reviewLater = () => {
    toast({ message: t("add.waiting.saved") });
    finish();
  };

  const throwAway = () => {
    if (waitingId) {
      const what = throwAwayWords(t, review.store);
      void saveNow({ what, save: throwAwayReceipt(waitingId).save }).then((outcome) => {
        if (outcome.kind === "saved") toast({ message: t("add.waiting.thrownAway") });
      });
    }
    finish();
  };

  return (
    <>
      <ReceiptList
        rows={review.rows}
        linked={review.linked}
        pendingCreates={review.pendingCreates}
        missing={review.missing}
        householdId={householdId}
        locations={context.locations}
        resolveBarcode={resolveBarcode}
        steps={steps}
        onMove={
          moves.home && waitingId
            ? { name: moves.home.name, open: () => moves.open({ id: waitingId, review }) }
            : undefined
        }
        onChange={edit}
        onAdd={add}
        // Closing would drop the changes made here, so it asks first once there are any.
        onLater={waitingId ? (edited ? () => setConfirmingClose(true) : reviewLater) : undefined}
        onClose={() => {
          if (asking) keepReviewing();
          else setConfirmingClose(true);
          return false;
        }}
      />
      {asking && (
        <LeaveReceiptSheet
          waiting={waitingId !== null}
          edited={edited}
          onKeep={keepReviewing}
          onLater={reviewLater}
          onThrowAway={throwAway}
        />
      )}
    </>
  );
}
