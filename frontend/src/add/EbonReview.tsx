import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { type AddCommand, newId, nowIso } from "../data/commands";
import { keys, useData, useFoodMap, useHousehold, useResolveBarcode } from "../data/queries";
import type { ImportedEbon } from "../data/speis";
import type { FoodChoice } from "../ui/model";
import { PrimaryButton, useToday } from "../ui/parts";
import { ConfirmSheet, DangerButton, SheetHost } from "../ui/Sheet";
import { useToast } from "../ui/toast";
import { useOnline } from "../ui/useOnline";
import { useReceiptSteps } from "./firstReceipt";
import { ReceiptList } from "./ReceiptList";
import { commitReceipt, type ReceiptReview, receipt } from "./receipt";
import { draftFor, type UnpackContext } from "./unpack";

type Props = { householdId: string; batch: ImportedEbon; onClose: () => void };

export default function EbonReview(props: Props) {
  const { householdId, batch, onClose } = props;
  const { t } = useTranslation();
  // Held as state, because the sheets opened in here render into this dialog.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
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
    dialog?.showModal();
    return () => dialog?.close();
  }, [dialog]);
  const ready = original.data && foods && home.data;
  return (
    <dialog
      ref={setDialog}
      onCancel={(event) => event.preventDefault()}
      aria-label={t("add.receipt.title")}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 backdrop:bg-black/40"
    >
      <SheetHost value={dialog}>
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
      </SheetHost>
    </dialog>
  );
}

// Use the original additions, not today's estimates, pack sizes or alias choices.
function initialReview(
  batch: ImportedEbon,
  adds: AddCommand[],
  foods: ReadonlyMap<string, FoodChoice>,
  context: UnpackContext,
): ReceiptReview | null {
  const events = new Map(adds.map((add) => [add.id, add]));
  const rows: ReceiptReview["rows"] = [];
  const linked = new Map<string, { foodId: string; variant: string | null }>();
  for (const item of batch.items) {
    const add = events.get(item.event_id);
    const food = foods.get(item.food_id);
    const location = context.locations.find((loc) => loc.id === item.location_id);
    if (!add?.receipt_text || !food || !location) return null;
    const text = add.receipt_text;
    const variant = add.variant ?? null;
    const units = item.units / (add.pack_size ?? 1);
    const unitPriceCents = add.unit_price_cents ?? null;
    const draft = draftFor(food, context, {
      receiptText: text,
      location,
      units,
      unitPriceCents,
      variant: variant ?? "",
      scannedPackSize: add.pack_size ?? null,
    });
    linked.set(text, { foodId: food.id, variant });
    rows.push({
      text,
      name: item.name,
      units,
      unitPriceCents,
      offered: { kind: "known", foodId: food.id, variant, units },
      line: {
        kind: "food",
        checked: true,
        suggested: false,
        draft: {
          ...draft,
          expiresOn: add.expires_on,
          dateKind: add.date_kind,
          expiryTouched: !add.estimated && add.expires_on !== null,
          packSize: add.pack_size ?? null,
        },
      },
    });
  }
  return { rows, linked, store: batch.store_key, missing: null, captureId: null, waitingId: null };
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
  const steps = useReceiptSteps(householdId, useHousehold(householdId).data?.totalAdded);
  const [initial] = useState(() => initialReview(batch, adds, foods, context));
  const [review, setReview] = useState(initial);
  const [discard, setDiscard] = useState(false);
  const save = useMutation({
    mutationFn: (updated: ReceiptReview) =>
      api.correctImport(householdId, batch.id, commitReceipt(updated, context).send),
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
  if (!review)
    return (
      <div className="unpack-page items-center justify-center gap-4 bg-canvas text-ink">
        <p role="status">{t("ebon.changed")}</p>
        <button type="button" className="min-h-11 font-bold" onClick={onClose}>
          {t("common.back")}
        </button>
      </div>
    );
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
        steps={steps}
        onChange={(event) => setReview(receipt(review, event, context))}
        finish={{
          label,
          anyway: label,
          icon: "check",
          correction: { locked: save.isPending || conflict, disabled, message },
        }}
        onAdd={() => {
          if (!disabled) save.mutate(review);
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
        <ConfirmSheet
          title={t("ebon.discard")}
          subtitle={t("ebon.unchanged")}
          onClose={() => setDiscard(false)}
        >
          <PrimaryButton onClick={() => setDiscard(false)}>{t("add.receipt.keep")}</PrimaryButton>
          <DangerButton onClick={onClose}>{t("add.leaveDiscard")}</DangerButton>
        </ConfirmSheet>
      )}
    </>
  );
}
