import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { type AddCommand, newId, nowIso } from "../data/commands";
import { toReceipt } from "../data/map";
import { keys, useData, useFoodMap, useHousehold, useResolveBarcode } from "../data/queries";
import type { ImportedEbon } from "../data/speis";
import type { FoodChoice } from "../ui/model";
import { PrimaryButton, useToday } from "../ui/parts";
import { useToast } from "../ui/toast";
import { useOnline } from "../ui/useOnline";
import { BottomSheet, DangerButton } from "./AddPage";
import { ReceiptList } from "./ReceiptList";
import { STORES } from "./ReceiptStores";
import { commitReceipt, receipt, receiptReview } from "./receipt";
import type { UnpackContext } from "./unpack";

type Props = { householdId: string; batch: ImportedEbon; onClose: () => void };

export default function EbonReview(props: Props) {
  const { householdId, batch, onClose } = props;
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const api = useData();
  const foods = useFoodMap(householdId);
  const home = useHousehold(householdId);
  const today = useToday();
  const original = useQuery({
    queryKey: ["importReview", householdId, batch.id],
    queryFn: () => api.reviewImport(householdId, batch.id),
    retry: false,
  });
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  const ready = original.data && foods && home.data;
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => event.preventDefault()}
      aria-label={t("add.receipt.title")}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 backdrop:bg-black/40"
    >
      {ready && foods && original.data ? (
        <Editor
          {...props}
          foods={foods}
          adds={original.data}
          context={{ locations: ready.locations, today, newId, now: nowIso }}
        />
      ) : (
        <div className="unpack-page items-center justify-center gap-4 bg-canvas text-ink">
          <p role="status">
            {original.isError || home.isError ? t("ebon.retry") : t("add.receipt.reading")}
          </p>
          <button type="button" className="min-h-11 font-bold" onClick={onClose}>
            {t("common.back")}
          </button>
        </div>
      )}
    </dialog>
  );
}

// Use the original additions, not today's estimates, pack sizes or alias choices.
function initialReview(
  batch: ImportedEbon,
  adds: AddCommand[],
  foods: ReadonlyMap<string, FoodChoice>,
  context: UnpackContext,
) {
  const read = toReceipt(
    {
      store: STORES.find((store) => store.name === batch.store)?.key ?? batch.store.toLowerCase(),
      missing: null,
      items: adds.map((add, index) => ({
        name: batch.items[index]?.name ?? add.receipt_text ?? "",
        text: add.receipt_text ?? null,
        units: (add.units ?? 1) / (add.pack_size ?? 1),
        unit_price_cents: add.unit_price_cents ?? null,
        match: { type: "known", food_id: add.food_id, variant: add.variant ?? null },
      })),
    },
    foods,
  );
  const review = receiptReview(read, context);
  for (const [index, row] of review.rows.entries()) {
    const add = adds[index];
    if (!add || row.line.kind !== "food") continue;
    const draft = row.line.draft;
    draft.location = context.locations.find((loc) => loc.id === add.location_id) ?? draft.location;
    draft.expiresOn = add.expires_on;
    draft.expiryTouched = !add.estimated && add.expires_on !== null;
    draft.dateKind = add.date_kind;
    draft.variant = add.variant ?? "";
    draft.packSize = add.pack_size ?? null;
    draft.scannedPackSize = draft.packSize;
  }
  return review;
}

function Editor({
  householdId,
  batch,
  onClose,
  foods,
  adds,
  context,
}: Props & { foods: ReadonlyMap<string, FoodChoice>; adds: AddCommand[]; context: UnpackContext }) {
  const { t } = useTranslation();
  const api = useData();
  const client = useQueryClient();
  const online = useOnline();
  const resolve = useResolveBarcode(householdId);
  const toast = useToast();
  const [initial] = useState(() => initialReview(batch, adds, foods, context));
  const [review, setReview] = useState(initial);
  const [discard, setDiscard] = useState(false);
  const save = useMutation({
    mutationFn: () => api.correctImport(householdId, batch.id, commitReceipt(review, context).send),
    retry: false,
    onSuccess: () => {
      onClose();
      toast({ message: t("ebon.updated") });
    },
    onSettled: () =>
      Promise.all(
        [
          keys.imports(householdId),
          keys.stock(householdId),
          keys.foods(householdId),
          keys.receiptLinks(householdId),
          ["history", householdId],
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  });
  const conflict = !batch.can_undo || (save.error instanceof ApiError && save.error.status === 409);
  const disabled = save.isPending || !online || conflict || review === initial;
  const label = save.isPending ? t("ebon.saving") : t("ebon.save");
  const message = conflict ? t("ebon.changed") : save.isError ? t("ebon.failed") : t("ebon.hint");
  return (
    <>
      <ReceiptList
        rows={review.rows}
        pendingCreates={review.pendingCreates}
        householdId={householdId}
        locations={context.locations}
        missing={null}
        resolveBarcode={resolve}
        onChange={(event) => setReview((current) => receipt(current, event, context))}
        finish={{
          label,
          anyway: label,
          icon: "check",
          correction: true,
          locked: save.isPending || conflict,
          disabled,
          message,
        }}
        onAdd={() => {
          if (!disabled) save.mutate();
        }}
        onClose={() => {
          if (save.isPending) return false;
          if (review === initial || conflict) {
            onClose();
            return true;
          }
          setDiscard(true);
          return false;
        }}
      />
      {discard && (
        <BottomSheet
          title={t("ebon.discard")}
          body={t("ebon.unchanged")}
          onCancel={() => setDiscard(false)}
        >
          <PrimaryButton onClick={() => setDiscard(false)}>{t("add.receipt.keep")}</PrimaryButton>
          <DangerButton onClick={onClose}>{t("add.leaveDiscard")}</DangerButton>
        </BottomSheet>
      )}
    </>
  );
}
