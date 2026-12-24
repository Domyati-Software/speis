import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { goneCommand, setExpiryCommand } from "../data/commands";
import { useCommands } from "../data/queries";
import { DisclosurePanel } from "../food/Disclosure";
import { Icon } from "./Icon";
import {
  abandoned,
  addDays,
  expiredItems,
  type IsoDate,
  relativeDay,
  type StockItem,
  UNEXPLAINED,
} from "./model";
import { PrimaryButton, Tile, useLanguage, useLotName, useToday } from "./parts";
import { SetDateSheet } from "./SetDateSheet";
import { partName, useStockAction } from "./StockCard";
import { SheetToast, useToast, useUndoable } from "./toast";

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
 * can be checked again in two days. Either date can be corrected from the package.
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

export function ExpiredSheet({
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
  const { send } = useCommands(householdId);
  const stockAction = useStockAction(householdId);
  const toast = useToast();
  const undoable = useUndoable(householdId);
  const [settingDate, setSettingDate] = useState(false);
  const [fixing, setFixing] = useState(false);
  const foodName = lotName(item, item.variant);
  const useBy = item.dateKind === "use_by";
  const estimated = item.estimated;
  const when = item.expiresOn ? relativeDay(item.expiresOn, today, t, language) : "";

  const answer = (action: "eaten" | "discarded") => {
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
  const correctKind = () => {
    const kind = useBy ? "best_before" : "use_by";
    send(setExpiryCommand(item, item.expiresOn, kind, { estimated: item.estimated }));
    toast({
      message: t(useBy ? "flows.expired.markedBestBefore" : "flows.expired.markedUseBy", {
        name: foodName,
      }),
    });
  };

  if (settingDate) {
    return (
      <SetDateSheet
        name={foodName}
        current={item}
        estimate={estimated ? UNEXPLAINED : null}
        units={item.units}
        onClose={() => setSettingDate(false)}
        onSave={(choice) => {
          setSettingDate(false);
          undoable(
            setExpiryCommand(item, choice.expiresOn, choice.dateKind, {
              estimated: false,
              units: choice.units,
            }),
            t("flows.setDate.saved", {
              name: partName(foodName, item, choice.units),
            }),
          );
          if (choice.expiresOn >= today && choice.units === item.units) onDone();
        }}
      />
    );
  }

  const kind = useBy ? "useBy" : "bestBefore";
  const message = estimated ? (`${kind}Estimated` as const) : kind;
  const editDate = () => setSettingDate(true);
  const fixId = `${item.id}-fix`;

  return (
    <Sheet label={t("flows.expired.label")} onClose={onLater} above={<SheetToast />}>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 shrink-0">
          <Tile
            short={item.short}
            icon={item.icon}
            variant={item.variant}
            tile={item.tile}
            size="xl"
            homemade={item.homemade}
          />
        </div>
        <div className="min-w-0 flex-1">
          <span
            className={`mb-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-extrabold ${
              estimated
                ? "bg-chip text-chip-ink"
                : useBy
                  ? "bg-danger/15 text-danger-ink"
                  : "bg-brand-soft text-brand-ink"
            }`}
          >
            {!estimated && <Icon name="calendar" size={12} />}
            {t(estimated ? "flows.expired.estimatedTag" : "flows.expired.manualTag")}
          </span>
          <h2 className="sheet-title">{t("flows.expired.title", { name: foodName })}</h2>
          <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">
            {t(`flows.expired.${message}`, { when })}
          </p>
        </div>
        <button
          type="button"
          className="pressable -mt-1 -mr-1 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2 pointer-hover:bg-chip"
          aria-label={t("detail.close")}
          onClick={onLater}
        >
          <Icon name="close" size={20} />
        </button>
      </div>
      <div
        className={`flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-[13px] leading-snug ${
          useBy ? "border-danger/35 bg-danger/12 text-danger-ink" : "border-line bg-card text-ink-2"
        }`}
      >
        <div className="mt-0.5 shrink-0">
          <Icon name={useBy ? "warn" : "eye"} size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="m-0">
            <strong
              className={useBy ? "font-extrabold text-danger-ink" : "font-extrabold text-ink"}
            >
              {t(`flows.expired.${message}ExplainTitle`)}
            </strong>
            {" — "}
            {t(`flows.expired.${message}Explain`)}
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
          className="pressable action-outline action-compact w-full gap-2.5 text-base text-ink"
        >
          <Icon name="bin" size={20} />
          {t("actions.discarded")}
        </button>
        {!useBy && (
          <button
            type="button"
            onClick={stillFine}
            className="pressable action-outline action-compact w-full flex-col gap-0 border-amber-line py-2 text-amber-ink"
          >
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Icon name="eye" size={18} />
              {t("flows.expired.stillFine")}
            </span>
            <span className="text-[12.5px] font-semibold">{t("flows.expired.stillFineHint")}</span>
          </button>
        )}
        <div className="flex flex-col">
          <button
            type="button"
            onClick={estimated ? () => setFixing((open) => !open) : editDate}
            aria-expanded={estimated ? fixing : undefined}
            aria-controls={estimated ? fixId : undefined}
            className="pressable -my-1 inline-flex min-h-11 items-center justify-center gap-1.5 self-center rounded-xl px-2 text-sm font-bold text-ink-3"
          >
            <Icon name="calendar" size={14} />
            {t(
              estimated
                ? "flows.expired.fix"
                : useBy
                  ? "flows.expired.correctDate"
                  : "flows.expired.changeDate",
            )}
          </button>
          {estimated && (
            <DisclosurePanel id={fixId} open={fixing}>
              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  onClick={editDate}
                  className="pressable action-outline action-inline w-full justify-start gap-2 rounded-2xl py-2 text-left text-ink-2"
                >
                  <Icon name="calendar" size={16} className="shrink-0" />
                  {t(useBy ? "flows.expired.correctDate" : "flows.expired.setBestBefore")}
                </button>
                <button
                  type="button"
                  onClick={correctKind}
                  className="pressable action-outline action-inline w-full justify-start gap-2 rounded-2xl py-2 text-left text-ink-2"
                >
                  <Icon name={useBy ? "eye" : "warn"} size={16} className="shrink-0" />
                  {t(useBy ? "flows.expired.markBestBefore" : "flows.expired.markUseBy")}
                </button>
              </div>
            </DisclosurePanel>
          )}
        </div>
      </div>
      <div className="-mt-1 -mb-2.5 mx-1 flex items-center justify-between">
        <span className="text-[13px] font-bold text-ink-2">
          {t("flows.expired.position", { position, count: total })}
        </span>
        <button
          type="button"
          onClick={onLater}
          className="pressable min-h-11 rounded-xl px-1 text-sm font-extrabold text-brand-ink"
        >
          {t("flows.expired.later")}
        </button>
      </div>
    </Sheet>
  );
}
