import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_UNITS } from "../data/apply";
import { takeOutCommand } from "../data/commands";
import { shortfall } from "../data/optimistic";
import { useFoodMap, useShopping, useStock } from "../data/queries";
import { BottomSheet } from "./BottomSheet";
import { Icon } from "./Icon";
import type { StockItem } from "./model";
import { PrimaryButton, Stepper, useLotName } from "./parts";
import { ShoppingStockSheet } from "./ShoppingStockSheet";
import { type StockAction, StockButton, useStockAction } from "./StockCard";
import { useUndoable } from "./toast";

type Reason = "eaten" | "discarded" | "gone";

type Target =
  | { kind: "remove"; id: string; reason: Reason | null }
  | { kind: "restock"; foodId: string; commandIds: string[] };

type Removal = {
  remaining: number;
  reason: Reason | null;
  /** Only the split step owns an eaten count. The rest were thrown away. */
  eaten: number | null;
};

export function useTakeOut(householdId: string) {
  const stockAction = useStockAction(householdId);
  const stock = useStock(householdId).data;
  const foods = useFoodMap(householdId);
  const shopping = useShopping(householdId).data;
  const [target, setTarget] = useState<Target | null>(null);
  const close = () => setTarget(null);

  function afterRemoval({ foodId }: StockItem, units: number, commandIds: string[]) {
    const total = stock?.reduce((sum, lot) => sum + (lot.foodId === foodId ? lot.units : 0), 0);
    if (total !== units + 1) return close();
    setTarget({ kind: "restock", foodId, commandIds });
  }

  const act = (item: StockItem, action: StockAction | "decrease") => {
    if (
      action === "decrease" ||
      (item.units > 1 && (action === "eaten" || action === "discarded"))
    ) {
      setTarget({ kind: "remove", id: item.id, reason: action === "decrease" ? null : action });
      return;
    }
    const id = stockAction(item, action);
    if (id && (action === "eaten" || action === "discarded" || action === "gone"))
      afterRemoval(item, 1, [id]);
  };
  if (target?.kind === "restock") {
    const { foodId, commandIds } = target;
    const food = foods?.get(foodId);
    const lots = stock?.filter((lot) => lot.foodId === foodId);
    const entry = shopping?.find((item) => commandIds.includes(item.entryId));
    const autoAdded = food ? shortfall(food.minQuantity, food.packSize ?? 1, 1) : 0;
    const sheet = food &&
      lots?.length === 1 &&
      lots[0]?.units === 1 &&
      entry?.source === "auto" &&
      entry.units === autoAdded &&
      !entry.checked &&
      !entry.claimedBy && (
        <ShoppingStockSheet
          householdId={householdId}
          check={{ food, lots, variant: null, quantity: 1, autoAdded }}
          otherUnits={0}
          onClose={close}
        />
      );
    return { act, sheet };
  }
  const item = target && stock?.find((lot) => lot.id === target.id);
  const sheet = item && (
    <TakeOutSheet
      key={item.units}
      householdId={householdId}
      item={item}
      initialReason={target.reason}
      onRemove={(reason, units) => stockAction(item, reason, units)}
      onSaved={(units, ids) => afterRemoval(item, units, ids)}
      onClose={close}
    />
  );
  return { act, sheet };
}

function TakeOutSheet({
  householdId,
  item,
  initialReason,
  onRemove,
  onSaved,
  onClose,
}: {
  householdId: string;
  item: StockItem;
  initialReason: Reason | null;
  onRemove: (reason: Reason, units: number) => string | undefined;
  onSaved: (units: number, ids: string[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useLotName()(item, item.variant);
  const undoable = useUndoable(householdId);
  const [draft, setDraft] = useState<Removal>({
    remaining: item.units - 1,
    reason: initialReason,
    eaten: null,
  });
  const { remaining, reason, eaten } = draft;
  const removed = item.units - remaining;
  const title = t(eaten === null ? "detail.whatHappened" : "detail.splitTitle");
  const delta = `${item.units} → ${remaining}`;
  const save = () => {
    if (eaten !== null) {
      const thrown = removed - eaten;
      const commands = [
        takeOutCommand(item, "eaten", eaten),
        takeOutCommand(item, "discarded", thrown),
      ];
      undoable(commands, t("flows.waste.headline", { eaten, thrown }));
      onSaved(
        removed,
        commands.map((command) => command.id),
      );
    } else if (reason) {
      const id = onRemove(reason, removed);
      if (id) onSaved(removed, [id]);
    }
  };

  return (
    <BottomSheet
      label={title}
      onClose={onClose}
      onBack={eaten === null ? undefined : () => setDraft({ ...draft, eaten: null })}
      footer={
        <>
          <PrimaryButton
            disabled={reason === null && eaten === null}
            icon={eaten === null ? undefined : "check"}
            onClick={save}
          >
            {t("common.save")}
          </PrimaryButton>
          <button
            type="button"
            onClick={onClose}
            className="pressable min-h-11 w-full rounded-xl text-sm font-semibold text-brand-ink"
          >
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4 overflow-y-auto">
        <header>
          <h2 aria-live="polite" className="m-0 text-xl font-semibold">
            {title}
          </h2>
          <p className="mt-1 mb-0 break-words text-sm text-ink-2">
            {name} · {item.location.name}
          </p>
        </header>
        {eaten === null ? (
          <>
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4">
              <div>
                <div aria-live="polite" className="text-base font-semibold tabular-nums">
                  {t("detail.fewer", { count: removed })}{" "}
                  <span className="whitespace-nowrap">{delta}</span>
                </div>
                {item.units > 1 && item.units <= MAX_UNITS && (
                  <button
                    type="button"
                    className="pressable -mb-2 min-h-10 text-sm font-semibold text-brand-ink disabled:text-ink-2"
                    disabled={remaining === 0}
                    onClick={() => setDraft({ ...draft, remaining: 0 })}
                  >
                    {t("takeOut.all", { count: item.units })}
                  </button>
                )}
              </div>
              <Stepper
                value={remaining}
                onChange={(remaining) => setDraft({ ...draft, remaining })}
                min={Math.max(0, item.units - MAX_UNITS)}
                max={item.units - 1}
                fewer={t("add.fewer")}
                more={t("add.more")}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 min-[390px]:grid-cols-4 min-[390px]:gap-1">
              <StockButton
                icon="check"
                label={t("actions.eaten")}
                selected={reason === "eaten"}
                onClick={() => setDraft({ ...draft, reason: "eaten" })}
              />
              <StockButton
                icon="bin"
                label={t("actions.discarded")}
                selected={reason === "discarded"}
                onClick={() => setDraft({ ...draft, reason: "discarded" })}
              />
              <StockButton
                icon="split"
                label={t("detail.split")}
                disabled={removed < 2}
                onClick={() => setDraft({ ...draft, eaten: removed - 1 })}
              />
              <StockButton
                icon="question"
                label={t("actions.gone")}
                selected={reason === "gone"}
                onClick={() => setDraft({ ...draft, reason: "gone" })}
              />
            </div>
          </>
        ) : (
          <>
            <div className="text-base font-semibold tabular-nums">{delta}</div>
            <div className="divide-y divide-divider rounded-2xl bg-card px-4">
              {(["eaten", "discarded"] as const).map((part) => (
                <fieldset
                  key={part}
                  aria-label={t(`actions.${part}`)}
                  className="m-0 flex min-w-0 items-center justify-between gap-2 border-0 px-0 py-3"
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Icon name={part === "eaten" ? "check" : "bin"} size={18} />
                    {t(`actions.${part}`)}
                  </span>
                  <Stepper
                    value={part === "eaten" ? eaten : removed - eaten}
                    onChange={(value) =>
                      setDraft({ ...draft, eaten: part === "eaten" ? value : removed - value })
                    }
                    max={removed - 1}
                    fewer={t("add.fewer")}
                    more={t("add.more")}
                  />
                </fieldset>
              ))}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}
