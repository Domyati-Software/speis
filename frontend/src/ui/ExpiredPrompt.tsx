import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { goneCommand, setExpiryCommand } from "../data/commands";
import { useCommands, useHousehold } from "../data/queries";
import { Icon } from "./Icon";
import {
  abandoned,
  addDays,
  expiredItems,
  type IsoDate,
  relativeDay,
  type StockItem,
} from "./model";
import { PrimaryButton, Tile, useLanguage, useLotName, useToday } from "./parts";
import { useStockAction } from "./StockCard";
import { useUndoable } from "./toast";

const laterKey = (householdId: string) => `speis.expired.later.${householdId}`;

function askedLaterOn(householdId: string): string | null {
  try {
    return localStorage.getItem(laterKey(householdId));
  } catch {
    return null;
  }
}

function askLater(householdId: string, today: IsoDate) {
  try {
    localStorage.setItem(laterKey(householdId), today);
  } catch {
    // Without storage the prompt comes back on the next visit, which is harmless.
  }
}

/**
 * "What happened to the Joghurt?": one sheet per item past its date, oldest first. Best before
 * can be "still fine" for two more days; use by cannot, but may have been frozen in time.
 */
export function ExpiredPrompt({
  householdId,
  items,
}: {
  householdId: string;
  items: readonly StockItem[];
}) {
  const today = useToday();
  const { send } = useCommands(householdId);
  const archived = useRef(new Set<string>());
  const [later, setLater] = useState(() => askedLaterOn(householdId) === today);
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const expired = expiredItems(items, today);
  const stale = expired.filter((item) => abandoned(item, today));
  const open = expired.filter((item) => !abandoned(item, today) && !handled.has(item.id));
  const total = open.length + handled.size;

  useEffect(() => {
    const fresh = stale.filter((item) => !archived.current.has(item.id));
    if (fresh.length === 0) return;
    for (const item of fresh) archived.current.add(item.id);
    send(...fresh.map(goneCommand));
  }, [stale, send]);

  const item = open[0];
  if (later || !item) return null;
  return (
    <ExpiredSheet
      key={item.id}
      householdId={householdId}
      item={item}
      position={handled.size + 1}
      total={total}
      onDone={() => setHandled((ids) => new Set([...ids, item.id]))}
      onLater={() => {
        askLater(householdId, today);
        setLater(true);
      }}
    />
  );
}

function ExpiredSheet({
  householdId,
  item,
  position,
  total,
  onDone,
  onLater,
}: {
  householdId: string;
  item: StockItem;
  position: number;
  total: number;
  onDone: () => void;
  onLater: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const language = useLanguage();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const stockAction = useStockAction(householdId);
  const undoable = useUndoable(householdId);
  const foodName = lotName(item, item.variant);
  const useBy = item.dateKind === "use_by";
  const freezer = household?.locations.find((l) => l.kind === "freezer");
  const when = item.expiresOn ? relativeDay(item.expiresOn, today, t, language) : "";
  const was = `${item.estimated ? "~ " : ""}${when}`;

  const answer = (action: "eaten" | "discarded" | "freeze") => {
    stockAction(item, action, item.units);
    onDone();
  };
  const stillFine = () => {
    undoable(
      setExpiryCommand(item, addDays(today, 2), item.dateKind, { estimated: true }),
      t("flows.expired.checkAgain", { name: foodName }),
    );
    onDone();
  };

  return (
    <Sheet label={t("flows.expired.label")} onClose={onLater}>
      <div className="flex items-center gap-3">
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          size="xl"
          homemade={item.homemade}
        />
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[21px] font-extrabold leading-tight">
            {t("flows.expired.title", { name: foodName })}
          </h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {t(useBy ? "flows.expired.useBy" : "flows.expired.bestBefore", { when: was })}
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <PrimaryButton icon="check" onClick={() => answer("eaten")}>
          {t("actions.eaten")}
        </PrimaryButton>
        <button
          type="button"
          onClick={() => answer("discarded")}
          className="pressable flex min-h-[52px] items-center justify-center gap-2.5 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-brand-ink"
        >
          <Icon name="bin" size={20} />
          {t("actions.discarded")}
        </button>
        {useBy ? (
          freezer &&
          item.location.kind !== "freezer" && (
            <button
              type="button"
              onClick={() => answer("freeze")}
              className="pressable flex min-h-[52px] flex-col items-center justify-center rounded-2xl border-[1.5px] border-line bg-card py-2 text-base font-extrabold text-brand-ink"
            >
              <span className="inline-flex items-center gap-2">
                <Icon name="snow" size={20} />
                {t("flows.expired.frozen")}
              </span>
              <span className="text-[13px] font-semibold text-ink-2">
                {t("flows.expired.frozenHint")}
              </span>
            </button>
          )
        ) : (
          <button
            type="button"
            onClick={stillFine}
            className="pressable flex min-h-[52px] flex-col items-center justify-center rounded-2xl border-[1.5px] border-amber-line bg-card py-2 text-base font-extrabold text-amber-ink"
          >
            <span className="inline-flex items-center gap-2">
              <Icon name="eye" size={20} />
              {t("flows.expired.stillFine")}
            </span>
            <span className="text-[13px] font-semibold">{t("flows.expired.stillFineHint")}</span>
          </button>
        )}
      </div>
      <div className="-mt-1 -mb-2.5 mx-1 flex items-center justify-between">
        <span className="text-[13px] font-bold text-ink-2">
          {t("flows.expired.position", { position, count: total })}
        </span>
        <button
          type="button"
          onClick={onLater}
          className="min-h-11 rounded-xl px-1 text-sm font-extrabold text-brand-ink"
        >
          {t("flows.expired.later")}
        </button>
      </div>
    </Sheet>
  );
}
